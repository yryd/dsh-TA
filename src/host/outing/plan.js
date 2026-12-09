/**
 * 每日自由出门计划 state/outing-plan.json。
 *
 * 计划只保存“今天什么时候、以什么模式出门”；隐藏候选只在宿主侧保存，
 * 对外摘要不包含候选文本。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { localClockText, todayText, writeAtomic } from '../storage/index.js'

export const PLAN_STATUSES = ['planned', 'running', 'done', 'skipped', 'failed', 'budget-exceeded']

export function outingPlanPath(config) {
  return resolve(config.taHome, 'state/outing-plan.json')
}

function minutesOf(clock) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(clock ?? ''))
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

function clockOf(minutes) {
  const value = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)))
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`
}

function moneyOrNull(value) {
  if (value === null || value === undefined) return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

/**
 * 有效时间窗：用户窗口与“辖区/回顾”时间求较早的结束点，避免自动出门
 * 撞上 22:45 辖区或 23:00 回顾。返回本地分钟数。
 */
export function readWindow(config) {
  const startMin = minutesOf(config.outingWindowStart) ?? 9 * 60
  const rawEndMin = minutesOf(config.outingWindowEnd) ?? 21 * 60 + 30
  const ritualClocks = []
  if (config.jurisdictionOutingEnabled !== false) ritualClocks.push(config.jurisdictionOutingTime)
  if (config.maintenanceEnabled !== false) ritualClocks.push(config.maintenanceTime)
  const ritualEnds = ritualClocks
    .map(minutesOf)
    // 只让落在时间窗内的辖区/回顾时间压缩结束点；更早的仪式时间不算重叠。
    .filter(value => Number.isInteger(value) && value > startMin)
  // 提前一分钟结束，避免正好在辖区/回顾那一分钟触发。
  const endMin = Math.min(rawEndMin, ...ritualEnds.map(value => value - 1))
  return {
    start: clockOf(startMin),
    end: clockOf(endMin),
    startMin,
    endMin,
    valid: endMin > startMin,
    windowStart: config.outingWindowStart,
    windowEnd: config.outingWindowEnd,
  }
}

function normalizePlan(value, today) {
  if (!value || typeof value !== 'object' || value.date !== today) return null
  const plan = {
    date: today,
    at: typeof value.at === 'string' ? value.at : '',
    status: PLAN_STATUSES.includes(value.status) ? value.status : 'planned',
    mode: ['deepen', 'explore'].includes(value.mode) ? value.mode : null,
    source: ['given', 'random', 'jurisdiction', 'memory'].includes(value.source) ? value.source : null,
    keyword: typeof value.keyword === 'string' && value.keyword.trim() ? value.keyword.trim() : null,
    hiddenSeeds: Array.isArray(value.hiddenSeeds)
      ? value.hiddenSeeds.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 10)
      : [],
    seedSource: typeof value.seedSource === 'string' && value.seedSource ? value.seedSource : null,
    budgetLimitCny: moneyOrNull(value.budgetLimitCny),
    inputVersion: Number.isSafeInteger(value.inputVersion) && value.inputVersion >= 0 ? value.inputVersion : 0,
    runningInputVersion: Number.isSafeInteger(value.runningInputVersion) && value.runningInputVersion >= 0
      ? value.runningInputVersion
      : null,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : '',
    finishedAt: typeof value.finishedAt === 'string' ? value.finishedAt : null,
    reason: typeof value.reason === 'string' ? value.reason : '',
  }
  return plan
}

export function readPlan(config, { now = Date.now() } = {}) {
  try {
    return normalizePlan(JSON.parse(readFileSync(outingPlanPath(config), 'utf8')), todayText(config))
  } catch {
    return null
  }
}

/** 不按日期过滤的原始计划，用于把“下一次出门”关键词带到新一天。 */
export function readRawPlan(config) {
  try {
    const value = JSON.parse(readFileSync(outingPlanPath(config), 'utf8'))
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

export function writePlan(config, plan) {
  writeAtomic(outingPlanPath(config), JSON.stringify(plan, null, 2) + '\n')
  return plan
}

/** 当天没有计划时随机选一个时间点；已有计划则原样返回（当天的 at 不重抽）。 */
export function ensurePlan(config, { now = Date.now(), random = Math.random } = {}) {
  const existing = readPlan(config, { now })
  const raw = readRawPlan(config)
  const window = readWindow(config)
  if (existing) {
    const atMinutes = minutesOf(existing.at)
    const atOutsideWindow = atMinutes !== null && window.valid
      && (atMinutes < window.startMin || atMinutes >= window.endMin)
    if (existing.status === 'planned' && atOutsideWindow) {
      // 用户改了时间窗：未开始的当天计划按新窗口重抽一次，避免静默跳过。
      existing.at = clockOf(window.startMin + Math.floor(random() * (window.endMin - window.startMin)))
      return writePlan(config, existing)
    }
    if (existing.at) return existing
    // 时间窗曾经无效时，用户当天改好配置后允许重新生成一次。
    if (existing.status !== 'skipped' || existing.reason !== 'invalid-window' || !window.valid) return existing
  }
  const today = todayText(config)
  // 关键词是“下一次出门”的一次性设置：当天计划结束/跳过但没消费时，跨天继续带着。
  const carriedKeyword = raw && typeof raw.keyword === 'string' && raw.keyword.trim()
    ? raw.keyword.trim()
    : null
  const plan = {
    date: today,
    at: window.valid ? clockOf(window.startMin + Math.floor(random() * (window.endMin - window.startMin))) : '',
    status: window.valid ? 'planned' : 'skipped',
    mode: null,
    source: null,
    keyword: carriedKeyword,
    hiddenSeeds: [],
    seedSource: null,
    budgetLimitCny: null,
    inputVersion: raw && Number.isSafeInteger(raw.inputVersion) && raw.inputVersion >= 0
      ? raw.inputVersion
      : 0,
    runningInputVersion: null,
    createdAt: new Date(now).toISOString(),
    startedAt: '',
    finishedAt: null,
    reason: window.valid ? '' : 'invalid-window',
  }
  return writePlan(config, plan)
}

export function updatePlan(config, patch, { now = Date.now() } = {}) {
  const plan = ensurePlan(config, { now })
  const next = { ...plan, ...patch }
  return writePlan(config, next)
}

export function setTodayKeyword(config, keyword, { now = Date.now() } = {}) {
  const plan = ensurePlan(config, { now })
  const text = String(keyword ?? '').trim()
  const patch = text
    ? { keyword: text, hiddenSeeds: [], seedSource: null, inputVersion: plan.inputVersion + 1 }
    : { keyword: null, hiddenSeeds: [], seedSource: null, inputVersion: plan.inputVersion + 1 }
  if (plan.status === 'failed' && text) patch.status = 'planned'
  return writePlan(config, { ...plan, ...patch })
}

export function setHiddenSeeds(config, {
  candidates = [], seedSource = 'mixed', ifVersion,
} = {}, { now = Date.now(), touch = true } = {}) {
  const plan = ensurePlan(config, { now })
  if (ifVersion !== undefined && Number(plan.inputVersion) !== Number(ifVersion)) return plan
  const hiddenSeeds = candidates.map(item => String(item ?? '').trim()).filter(Boolean).slice(0, 10)
  const patch = hiddenSeeds.length
    ? { hiddenSeeds, seedSource: seedSource || 'mixed', keyword: null }
    : { hiddenSeeds: [], seedSource: null }
  patch.inputVersion = touch ? plan.inputVersion + 1 : plan.inputVersion
  if (plan.status === 'failed' && hiddenSeeds.length) patch.status = 'planned'
  return writePlan(config, { ...plan, ...patch })
}

export function clearHiddenSeeds(config, { now = Date.now(), touch = true, ifVersion } = {}) {
  return setHiddenSeeds(config, { candidates: [], ifVersion }, { now, touch })
}

/**
 * 消费“下一次出门”关键词。关键词匹配或 force 时清空；不匹配说明本次是
 * 另一趟出门，保留给下一次。
 */
export function consumePlanKeyword(config, {
  keyword = '', force = false, version, now = Date.now(),
} = {}) {
  const plan = readPlan(config, { now })
  if (!plan || !plan.keyword) return plan
  if (version !== undefined && Number(plan.inputVersion) !== Number(version)) return plan
  if (!force && keyword && plan.keyword !== String(keyword).trim()) return plan
  return writePlan(config, { ...plan, keyword: null })
}

export function markPlanRunning(config, {
  mode, source, seedSource = null, budgetLimitCny = null, inputVersion,
} = {}, { now = Date.now() } = {}) {
  const plan = ensurePlan(config, { now })
  const sameInput = !Number.isSafeInteger(inputVersion) || plan.inputVersion === inputVersion
  return writePlan(config, {
    ...plan,
    status: 'running',
    mode,
    source,
    seedSource: sameInput ? seedSource : plan.seedSource,
    budgetLimitCny,
    runningInputVersion: Number.isSafeInteger(inputVersion) ? inputVersion : plan.inputVersion,
    startedAt: new Date(now).toISOString(),
    finishedAt: null,
    reason: '',
  }, { now })
}

export function markPlanFinished(config, status, {
  reason = '', inputVersion, now = Date.now(),
} = {}) {
  const plan = readPlan(config, { now })
  if (!plan) return null
  const consumed = status === 'done' || status === 'budget-exceeded'
  const sameInput = inputVersion === undefined || Number(plan.inputVersion) === Number(inputVersion)
  return writePlan(config, {
    ...plan,
    status,
    hiddenSeeds: sameInput ? [] : plan.hiddenSeeds,
    keyword: consumed && sameInput ? null : plan.keyword,
    runningInputVersion: null,
    finishedAt: new Date(now).toISOString(),
    reason,
  })
}

export function planAtReached(config, plan, now = Date.now()) {
  if (!plan?.at) return false
  return localClockText(config, now) >= plan.at
}

export function planWindowEnded(config, plan, now = Date.now()) {
  const window = readWindow(config)
  if (!window.valid) return true
  return localClockText(config, now) > window.end
}

/**
 * 根据今日关键词/隐藏候选/权重得到本次方向。
 * 返回 { mode, source, keyword, candidates }；不生成候选（由调用方生成）。
 */
export function resolveDirection(config, plan, { random = Math.random } = {}) {
  if (plan?.keyword) {
    return { mode: 'explore', source: 'given', keyword: plan.keyword, candidates: [] }
  }
  if (Array.isArray(plan?.hiddenSeeds) && plan.hiddenSeeds.length > 0) {
    return { mode: 'explore', source: 'random', keyword: null, candidates: plan.hiddenSeeds.slice() }
  }
  const weight = Number.isFinite(config.outingDeepenWeight) ? config.outingDeepenWeight : 60
  if (random() * 100 < weight) {
    return { mode: 'deepen', source: 'memory', keyword: null, candidates: [] }
  }
  return { mode: 'explore', source: 'random', keyword: null, candidates: [] }
}

/** 对外计划摘要：绝不包含 hiddenSeeds 文本。 */
export function planSummary(plan) {
  if (!plan) return null
  return {
    date: plan.date,
    at: plan.at,
    status: plan.status,
    mode: plan.mode,
    source: plan.source,
    keyword: plan.keyword,
    hasHiddenSeeds: plan.hiddenSeeds.length > 0,
    hiddenSeedCount: plan.hiddenSeeds.length,
    seedSource: plan.seedSource,
    budgetLimitCny: plan.budgetLimitCny,
    createdAt: plan.createdAt,
    finishedAt: plan.finishedAt,
    reason: plan.reason,
  }
}
