/**
 * 出门状态：当天计数与唯一进行中的 episode。
 *
 * 只负责 state/outing.json 的读写和 start/mark/clear 这些原子动作；
 * 记录、历史、计划、预算分别在 record/history/plan/budget 模块里。
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { todayText, writeAtomic } from '../storage/index.js'

export const OUTING_LIMIT_PER_DAY = 4
export const OUTING_TIMEOUT_MS = 20 * 60 * 1000
export const OUTING_MAX_CHARS = 6000

export const OUTING_MODES = ['deepen', 'explore']
export const OUTING_SOURCES = ['given', 'random', 'jurisdiction', 'memory']

export function outingStatePath(config) {
  return resolve(config.taHome, 'state/outing.json')
}

function finiteCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function finiteMoney(value) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : 0
}

function cleanText(value) {
  return String(value ?? '').trim()
}

/**
 * 归一化 active。旧版本只有 destination/purpose，读取时映射到 keyword/intent，
 * 这样升级当天不会因为存在旧 active 而报错。
 */
export function normalizeActive(value) {
  if (!value || typeof value !== 'object') return null
  const keyword = cleanText(value.keyword ?? value.destination)
  if (!keyword) return null
  const mode = OUTING_MODES.includes(value.mode) ? value.mode : 'explore'
  const source = OUTING_SOURCES.includes(value.source)
    ? value.source
    : (value.destination === '辖区' ? 'jurisdiction' : 'given')
  return {
    id: typeof value.id === 'string' && value.id ? value.id : randomUUID(),
    keyword,
    mode,
    source,
    ...(typeof value.seedSource === 'string' && value.seedSource ? { seedSource: value.seedSource } : {}),
    ...(cleanText(value.intent ?? value.purpose) ? { intent: cleanText(value.intent ?? value.purpose) } : {}),
    provider: typeof value.provider === 'string' && value.provider ? value.provider : '',
    runId: typeof value.runId === 'string' && value.runId ? value.runId : null,
    phase: ['pending', 'dispatched', 'active'].includes(value.phase) ? value.phase : 'active',
    reserved: value.reserved === true,
    startedAt: typeof value.startedAt === 'string' && value.startedAt ? value.startedAt : new Date().toISOString(),
    date: typeof value.date === 'string' && value.date ? value.date : '',
    ...(typeof value.sessionId === 'string' && value.sessionId ? { sessionId: value.sessionId } : {}),
    inputVersion: Number.isSafeInteger(value.inputVersion) && value.inputVersion >= 0 ? value.inputVersion : null,
    budgetLimitCny: value.budgetLimitCny === null || value.budgetLimitCny === undefined
      ? null
      : finiteMoney(value.budgetLimitCny),
    spentCny: finiteMoney(value.spentCny),
    totalCostCny: finiteMoney(value.totalCostCny),
    ...(typeof value.updatedAt === 'string' && value.updatedAt ? { updatedAt: value.updatedAt } : {}),
  }
}

export function readOutingState(config) {
  const today = todayText(config)
  try {
    const state = JSON.parse(readFileSync(outingStatePath(config), 'utf8'))
    if (!state || typeof state !== 'object') return { day: today, count: 0, active: null }
    // 每日次数按日期重置，但进行中的 active 不因跨午夜消失；是否陈旧由
    // startedAt + outingStaleMinutes 判断，而不是由 state.day 判断。
    return {
      day: today,
      count: state.day === today ? finiteCount(state.count) : 0,
      active: normalizeActive(state.active),
    }
  } catch {
    return { day: today, count: 0, active: null }
  }
}

export function writeOutingState(config, state) {
  writeAtomic(outingStatePath(config), JSON.stringify(state, null, 2) + '\n')
  return state
}

/** 当前是否有进行中的出门；供维护 D9 等待/跳过判断。 */
export function readOutingActive(config) {
  return readOutingState(config).active
}

export function staleMs(config) {
  const minutes = Number(config?.outingStaleMinutes)
  const value = Number.isFinite(minutes) && minutes >= 1 ? Math.min(240, Math.round(minutes)) : 20
  return value * 60 * 1000
}

export function isActiveFresh(active, nowMs = Date.now(), config = {}) {
  if (!active) return false
  const started = Date.parse(active.startedAt)
  return Number.isFinite(started) && nowMs - started < staleMs(config)
}

/**
 * 开始一次出门。
 * 返回 { started, trip, message }；已有一个新鲜 active 时 started=false，
 * 不覆盖原 active，也不增加当天次数。
 */
export function startOuting(config, args = {}, { nowMs = Date.now(), sessionId, inputVersion } = {}) {
  const state = readOutingState(config)
  if (state.active) {
    if (isActiveFresh(state.active, nowMs, config)) {
      // 宿主已为这次运行创建占位并绑定会话；旧会话再次调用 start 只返回
      // 同一个 trip，不重复计次、不重复消费一次性输入。
      if (sessionId && state.active.sessionId === String(sessionId)) {
        const chosen = cleanText(args.keyword ?? args.destination)
        if (
          chosen
          && state.active.reserved === true
          && !['given', 'jurisdiction'].includes(state.active.source)
          && ['随机探索', '深入探索'].includes(state.active.keyword)
        ) {
          state.active.keyword = chosen
          if (OUTING_MODES.includes(args.mode)) state.active.mode = args.mode
          writeOutingState(config, state)
        }
        return {
          started: false,
          adopted: true,
          trip: state.active,
          message: `这次出门已由宿主开始：${state.active.keyword}`,
        }
      }
      return {
        started: false,
        trip: state.active,
        message: `已有出门进行中：${state.active.keyword}（${state.active.startedAt}）`,
      }
    }
    state.active = null
  }
  const limit = Number.isSafeInteger(config.outingMaxPerDay) ? config.outingMaxPerDay : OUTING_LIMIT_PER_DAY
  if (state.count >= limit) throw new Error('今天的出门次数已用完')
  const keyword = cleanText(args.keyword ?? args.destination)
  if (!keyword) throw new Error('keyword is required')
  const mode = OUTING_MODES.includes(args.mode) ? args.mode : 'explore'
  const source = OUTING_SOURCES.includes(args.source)
    ? args.source
    : (mode === 'deepen' ? 'memory' : 'given')
  const budgetLimitCny = args.budgetLimitCny === null || args.budgetLimitCny === undefined
    ? null
    : finiteMoney(args.budgetLimitCny)
  const trip = {
    id: randomUUID(),
    keyword,
    mode,
    source,
    ...(typeof args.seedSource === 'string' && args.seedSource ? { seedSource: args.seedSource } : {}),
    ...(cleanText(args.intent) ? { intent: cleanText(args.intent) } : {}),
    provider: typeof config.outingSearchProvider === 'string' ? config.outingSearchProvider : 'web',
    startedAt: new Date(nowMs).toISOString(),
    date: state.day,
    ...(sessionId ? { sessionId: String(sessionId) } : {}),
    inputVersion: Number.isSafeInteger(inputVersion) && inputVersion >= 0 ? inputVersion : null,
    budgetLimitCny,
    spentCny: 0,
    totalCostCny: 0,
  }
  state.active = trip
  state.count += 1
  writeOutingState(config, state)
  return { started: true, trip, message: `出门开始：${keyword}` }
}

function outingStateError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

/**
 * 创建会话前先持久化占位：runId、输入版本、主题、预算和日期。
 * 这一步是同步的，用来关闭“followup 已发出、模型尚未 start”的并发窗口。
 */
export function reserveOuting(config, args = {}, { nowMs = Date.now(), runId = null } = {}) {
  const state = readOutingState(config)
  if (state.active) {
    if (isActiveFresh(state.active, nowMs, config)) {
      if (runId && state.active.runId === runId) {
        return { reserved: false, reused: true, trip: state.active }
      }
      throw outingStateError('OUTING_ACTIVE', `已有出门进行中：${state.active.keyword}`)
    }
    state.active = null
  }
  const limit = Number.isSafeInteger(config.outingMaxPerDay) ? config.outingMaxPerDay : OUTING_LIMIT_PER_DAY
  if (state.count >= limit) throw outingStateError('OUTING_LIMIT', '今天的出门次数已用完')
  const source = OUTING_SOURCES.includes(args.source)
    ? args.source
    : (args.mode === 'deepen' ? 'memory' : 'given')
  const fallback = source === 'jurisdiction' ? '辖区' : (args.mode === 'deepen' ? '深入探索' : '随机探索')
  const keyword = cleanText(args.keyword ?? args.destination) || fallback
  const mode = OUTING_MODES.includes(args.mode) ? args.mode : 'explore'
  const trip = {
    id: randomUUID(),
    runId: runId ?? randomUUID(),
    phase: 'pending',
    reserved: true,
    keyword,
    mode,
    source,
    ...(typeof args.seedSource === 'string' && args.seedSource ? { seedSource: args.seedSource } : {}),
    ...(cleanText(args.intent) ? { intent: cleanText(args.intent) } : {}),
    provider: typeof config.outingSearchProvider === 'string' ? config.outingSearchProvider : 'web',
    startedAt: new Date(nowMs).toISOString(),
    date: state.day,
    inputVersion: Number.isSafeInteger(args.inputVersion) && args.inputVersion >= 0 ? args.inputVersion : null,
    budgetLimitCny: args.budgetLimitCny === null || args.budgetLimitCny === undefined
      ? null
      : finiteMoney(args.budgetLimitCny),
    spentCny: 0,
    totalCostCny: 0,
  }
  state.active = trip
  state.count += 1
  writeOutingState(config, state)
  return { reserved: true, trip }
}

export function updateOutingReservation(config, tripId, patch = {}) {
  const state = readOutingState(config)
  if (!state.active || state.active.id !== tripId) return null
  const allowed = ['keyword', 'mode', 'source', 'seedSource', 'intent', 'budgetLimitCny', 'inputVersion', 'phase']
  for (const key of allowed) {
    if (patch[key] === undefined) continue
    state.active[key] = patch[key]
  }
  writeOutingState(config, state)
  return state.active
}

export function bindOutingSession(config, tripId, sessionId) {
  const state = readOutingState(config)
  if (!state.active || state.active.id !== tripId) return null
  state.active.sessionId = String(sessionId)
  state.active.phase = 'dispatched'
  writeOutingState(config, state)
  return state.active
}

/** 创建会话/发送场景失败时释放占位，并归还这次预占的每日次数。 */
export function releaseOutingReservation(config, tripId) {
  const state = readOutingState(config)
  if (!state.active || state.active.id !== tripId) return false
  if (state.active.reserved !== true) return false
  state.active = null
  state.count = Math.max(0, state.count - 1)
  writeOutingState(config, state)
  return true
}

/**
 * 预算 monitor 在每个 assistant step 后回写：
 * - spentCny：当前 turn 尚未进账本的花费（pre-flight 只加这一部分）；
 * - totalCostCny：本次出门累计实际花费（finish/history 用）。
 * addCostCny 为本次增量，避免重复累加。
 */
export function markActiveCost(config, tripId, {
  spentCny, addCostCny = 0, nowMs = Date.now(),
} = {}) {
  const state = readOutingState(config)
  if (!state.active) return null
  if (tripId && state.active.id !== tripId) return null
  state.active.spentCny = Math.max(0, finiteMoney(spentCny))
  state.active.totalCostCny = Math.max(0, finiteMoney(state.active.totalCostCny) + finiteMoney(addCostCny))
  state.active.updatedAt = new Date(nowMs).toISOString()
  writeOutingState(config, state)
  return state.active
}

/** 兼容旧调用：按 spentCny 的增量累加 totalCostCny。 */
export function markActiveSpent(config, tripId, spentCny, { nowMs = Date.now() } = {}) {
  const state = readOutingState(config)
  const active = state.active
  if (!active) return null
  if (tripId && active.id !== tripId) return null
  const next = Math.max(0, finiteMoney(spentCny))
  const delta = Math.max(0, next - finiteMoney(active.spentCny))
  return markActiveCost(config, tripId, { spentCny: next, addCostCny: delta, nowMs })
}

/** 一个 turn 结束后，该 turn 的花费已经写入 usage 账本，active 不再重复计。 */
export function resetActiveSpent(config, sessionId) {
  const state = readOutingState(config)
  if (!state.active) return null
  if (sessionId && state.active.sessionId !== String(sessionId)) return null
  state.active.spentCny = 0
  writeOutingState(config, state)
  return state.active
}

/** monitor 在 active 尚未建立时用 sessionId 绑定；避免串写到别的 trip。 */
export function activeForSession(config, sessionId) {
  const active = readOutingActive(config)
  if (!active) return null
  if (!sessionId) return active
  return active.sessionId === String(sessionId) ? active : null
}

export function clearActive(config, tripId) {
  const state = readOutingState(config)
  if (!state.active) return false
  if (tripId && state.active.id !== tripId) return false
  state.active = null
  writeOutingState(config, state)
  return true
}
