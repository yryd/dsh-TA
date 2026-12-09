/**
 * 维护状态机：单日单次主运行 + 失败阶段有界重试。
 *
 * 所有跨进程状态都落在 state/maintenance-state.json；runDate 在启动时固定，
 * 跨午夜不改写，避免一次运行被拆成两天。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  addLocalDays, localClockText, localDateText, localWeekday, writeAtomic, zonedIso,
} from '../storage/index.js'

export const MAINTENANCE_STATE_FILE = 'state/maintenance-state.json'

export function maintenanceStatePath(config) {
  return resolve(config.taHome, MAINTENANCE_STATE_FILE)
}

export function emptyMaintenanceState() {
  return {
    version: 1,
    lastSuccessDate: null,
    lastAttemptAt: null,
    attemptDate: null,
    attemptsToday: 0,
    nextRetryAt: null,
    consecutiveFailures: 0,
    currentRun: null,
    lastRun: null,
    weekly: { anchor: null, lastSuccessAnchor: null, retryCount: 0 },
  }
}

function textOrNull(value) {
  return typeof value === 'string' && value ? value : null
}

function integerOrZero(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function normalizeMaintenanceState(value) {
  const base = emptyMaintenanceState()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return base
  const weekly = value.weekly && typeof value.weekly === 'object' ? value.weekly : {}
  return {
    version: 1,
    lastSuccessDate: textOrNull(value.lastSuccessDate),
    lastAttemptAt: textOrNull(value.lastAttemptAt),
    attemptDate: textOrNull(value.attemptDate),
    attemptsToday: integerOrZero(value.attemptsToday),
    nextRetryAt: textOrNull(value.nextRetryAt),
    consecutiveFailures: integerOrZero(value.consecutiveFailures),
    currentRun: value.currentRun && typeof value.currentRun === 'object'
      ? {
        runId: textOrNull(value.currentRun.runId),
        runDate: textOrNull(value.currentRun.runDate),
        startedAt: textOrNull(value.currentRun.startedAt),
      }
      : null,
    lastRun: value.lastRun && typeof value.lastRun === 'object'
      ? {
        runId: textOrNull(value.lastRun.runId),
        runDate: textOrNull(value.lastRun.runDate),
        status: textOrNull(value.lastRun.status),
        startedAt: textOrNull(value.lastRun.startedAt),
        finishedAt: textOrNull(value.lastRun.finishedAt),
        kind: textOrNull(value.lastRun.kind),
        targets: Array.isArray(value.lastRun.targets)
          ? value.lastRun.targets.filter(target => typeof target === 'string')
          : [],
      }
      : null,
    weekly: {
      anchor: textOrNull(weekly.anchor),
      lastSuccessAnchor: textOrNull(weekly.lastSuccessAnchor),
      retryCount: integerOrZero(weekly.retryCount),
    },
  }
}

export function readMaintenanceState(config) {
  try {
    return normalizeMaintenanceState(JSON.parse(readFileSync(maintenanceStatePath(config), 'utf8')))
  } catch {
    return emptyMaintenanceState()
  }
}

export function writeMaintenanceState(config, state) {
  writeAtomic(maintenanceStatePath(config), JSON.stringify(state, null, 2) + '\n')
  return state
}

/** `run-YYYYMMDD-HHmm`，时间取配置时区的本地时间。 */
export function runIdFor(config, nowMs = Date.now()) {
  const date = localDateText(config, nowMs).replaceAll('-', '')
  const clock = localClockText(config, nowMs).replace(':', '')
  return `run-${date}-${clock}`
}

/** 最近一个 weeklyDay 的本地日期（含今天）。 */
export function weeklyAnchor(config, dateText = localDateText(config), weeklyDay = config.weeklyDay) {
  const weekday = localWeekday(dateText, config.timezone)
  const back = (weekday - Number(weeklyDay ?? 0) + 7) % 7
  return addLocalDays(dateText, -back)
}

/** 周更是否到期：同一 anchor 成功后不重复；失败最多补做 3 次。 */
export function weeklyDue(state, config, nowMs = Date.now()) {
  const anchor = weeklyAnchor(config, localDateText(config, nowMs))
  if (state.weekly.lastSuccessAnchor === anchor) return { due: false, reason: 'weekly-done', anchor }
  const retryCount = state.weekly.anchor === anchor ? state.weekly.retryCount : 0
  if (retryCount >= 3) return { due: false, reason: 'weekly-exhausted', anchor, retryCount }
  return { due: true, anchor, retryCount }
}

/** 周更结果写回；anchor 与本次运行一致。 */
export function markWeeklyResult(state, { anchor, success }) {
  if (!anchor) return state
  if (success) {
    state.weekly = { anchor, lastSuccessAnchor: anchor, retryCount: 0 }
  } else {
    const retryCount = state.weekly.anchor === anchor ? state.weekly.retryCount + 1 : 1
    state.weekly = { anchor, lastSuccessAnchor: state.weekly.lastSuccessAnchor, retryCount }
  }
  return state
}

/**
 * 判断当前是否应当启动一次主运行。
 * 返回 { due, reason, runDate, attemptsToday }；不修改传入的 state。
 */
export function evaluateMaintenance(state, config, nowMs = Date.now()) {
  const runDate = localDateText(config, nowMs)
  const clock = localClockText(config, nowMs)
  if (config.maintenanceEnabled !== true) return { due: false, reason: 'disabled', runDate }
  if (state.currentRun) return { due: false, reason: 'run-in-progress', runDate }
  if (clock < config.maintenanceTime) return { due: false, reason: 'before-time', runDate }
  if (state.lastSuccessDate === runDate) return { due: false, reason: 'already-succeeded', runDate }

  const attempts = state.attemptDate === runDate ? state.attemptsToday : 0
  if (attempts >= config.maintenanceMaxAttempts) {
    return { due: false, reason: 'attempts-exhausted', runDate, attemptsToday: attempts }
  }
  if (state.nextRetryAt) {
    const retryAt = Date.parse(state.nextRetryAt)
    if (Number.isFinite(retryAt) && retryAt > nowMs) {
      return { due: false, reason: 'retry-wait', runDate, retryAt: state.nextRetryAt, attemptsToday: attempts }
    }
  }
  return { due: true, reason: 'due', runDate, attemptsToday: attempts }
}

/** 记一次尝试，返回新的 state（原地修改）。 */
export function beginRun(config, state, { runId, runDate, nowMs = Date.now() }) {
  if (state.attemptDate !== runDate) {
    state.attemptDate = runDate
    state.attemptsToday = 0
  }
  state.attemptsToday += 1
  state.lastAttemptAt = zonedIso(config, nowMs)
  state.currentRun = { runId, runDate, startedAt: state.lastAttemptAt }
  return state
}

/**
 * 结束一次运行。
 * success 为 true 时才写 lastSuccessDate；失败按剩余次数安排 30 分钟后的重试。
 */
export function finishRun(config, state, {
  runId, runDate, status, success, nowMs = Date.now(),
}) {
  const finishedAt = zonedIso(config, nowMs)
  state.lastRun = {
    runId,
    runDate,
    status,
    startedAt: state.currentRun?.runId === runId ? state.currentRun.startedAt : null,
    finishedAt,
  }
  state.currentRun = null
  if (success) {
    state.lastSuccessDate = runDate
    state.consecutiveFailures = 0
    state.nextRetryAt = null
    return state
  }
  state.consecutiveFailures += 1
  const attempts = state.attemptDate === runDate ? state.attemptsToday : 1
  state.nextRetryAt = attempts < config.maintenanceMaxAttempts
    ? zonedIso(config, nowMs + config.maintenanceRetryMinutes * 60_000)
    : null
  return state
}
