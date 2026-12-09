/**
 * 出门域对外入口。
 *
 * 其它模块只依赖这里：状态、记录、历史、计划、预算、清理。
 * 记录文件在 outings/，计划在 state/outing-plan.json，历史在 state/outing-history.json。
 */

import { todayText } from '../storage/index.js'
import { isTaHome } from '../settings/home.js'
import {
  OUTING_LIMIT_PER_DAY, OUTING_MAX_CHARS, OUTING_MODES, OUTING_SOURCES, OUTING_TIMEOUT_MS,
  activeForSession, bindOutingSession, clearActive, isActiveFresh, markActiveCost, markActiveSpent, normalizeActive,
  releaseOutingReservation, reserveOuting, updateOutingReservation,
  outingStatePath, readOutingActive, readOutingState, resetActiveSpent, startOuting as startOutingState,
  writeOutingState,
} from './state.js'
import { writeAbortRecord, writeOutingRecord } from './record.js'
import {
  HISTORY_LIMIT, appendHistory, outingHistoryPath, readHistory, recentOutings, scanHistory, writeHistory,
} from './history.js'
import { cleanupOutings } from './cleanup.js'
import {
  clearHiddenSeeds, consumePlanKeyword, ensurePlan, markPlanFinished, markPlanRunning, outingPlanPath,
  planAtReached, planSummary, planWindowEnded, readPlan, readRawPlan, readWindow, resolveDirection,
  setHiddenSeeds, setTodayKeyword, updatePlan,
} from './plan.js'
import {
  OutingBudgetMonitor, abortActiveOuting, budgetCurrency, outingBudgetStatus, preflightBudget,
  todayOutingUsage,
} from './budget.js'

export {
  HISTORY_LIMIT, OUTING_LIMIT_PER_DAY, OUTING_MAX_CHARS, OUTING_MODES, OUTING_SOURCES, OUTING_TIMEOUT_MS,
  activeForSession, bindOutingSession, clearActive, markActiveCost, markActiveSpent, releaseOutingReservation,
  reserveOuting, resetActiveSpent, updateOutingReservation,
  OutingBudgetMonitor, abortActiveOuting, budgetCurrency, cleanupOutings, clearHiddenSeeds, ensurePlan,
  consumePlanKeyword, isActiveFresh, markPlanFinished, markPlanRunning, normalizeActive, outingBudgetStatus,
  outingHistoryPath, outingPlanPath, outingStatePath, planAtReached, planSummary, planWindowEnded,
  preflightBudget, readHistory, readOutingActive, readOutingState, readPlan, readRawPlan, readWindow, recentOutings,
  resolveDirection, scanHistory, setHiddenSeeds, setTodayKeyword, todayOutingUsage, updatePlan,
  writeHistory, writeOutingState,
}

export function startOuting(config, args = {}, options = {}) {
  return startOutingState(config, args, options)
}

/**
 * 正常结束：写记录、更新 history、清 active、结算当天计划。
 * 返回写出的相对路径，供工具回显。
 */
export function finishOuting(config, args = {}, { sessionId, nowMs = Date.now() } = {}) {
  const state = readOutingState(config)
  if (!state.active) throw new Error('当前没有进行中的出门')
  const trip = state.active
  if (trip.sessionId && sessionId && String(sessionId) !== trip.sessionId) {
    throw new Error('当前进行中的出门不属于这个会话')
  }
  if (!isActiveFresh(trip, nowMs, config)) {
    // 超时后仍允许补写，但记录标题会标“超时”；不在这里丢弃内容。
  }
  const costCny = Math.max(Number(trip.totalCostCny) || 0, Number(trip.spentCny) || 0)
  const relative = writeOutingRecord(config, trip, args, {
    sessionId: sessionId ?? trip.sessionId,
    finishedAt: new Date(nowMs).toISOString(),
    costCny,
    budgetLimitCny: trip.budgetLimitCny,
    budgetStatus: 'ok',
  })
  const followup = String(args.followups ?? '').trim()
  try {
    appendHistory(config, {
      date: trip.date || todayText(config),
      keyword: trip.keyword,
      mode: trip.mode,
      source: trip.source,
      seedSource: trip.seedSource,
      path: relative,
      followup,
      costCny,
      budgetStatus: 'ok',
      id: `outing:${trip.id}`,
    })
  } catch {
    /* 记录已经写出；history 失败下次扫描可补 */
  }
  clearActive(config, trip.id)
  finishPlanForTrip(config, trip)
  return relative
}

function finishPlanForTrip(config, trip) {
  const plan = readPlan(config)
  if (!plan) return
  if (trip.source === 'jurisdiction') return
  if (plan.status === 'running' && trip.source !== 'jurisdiction') {
    markPlanFinished(config, 'done', Number.isSafeInteger(trip.inputVersion)
      ? { inputVersion: trip.inputVersion }
      : {})
    return
  }
  // 手动/聊天出门不结算自动计划，但一次性关键词/隐藏候选在出门后清空。
  const sameInput = !Number.isSafeInteger(trip.inputVersion)
    || Number(plan.inputVersion) === Number(trip.inputVersion)
  if (!sameInput) return
  if (plan.hiddenSeeds.length > 0) clearHiddenSeeds(config, { touch: false })
  if (trip.source === 'given') {
    consumePlanKeyword(config, {
      keyword: trip.keyword,
      ...(Number.isSafeInteger(trip.inputVersion) ? { version: trip.inputVersion } : {}),
    })
  }
}

/**
 * 预算/取消中止：只在 active 仍属于该次出门时写中止记录。
 */
export function abortOuting(config, options = {}) {
  return abortActiveOuting(config, options)
}

/** API/工具用的统一摘要；hiddenSeeds 永不出现在返回值里。 */
export function readOutingView(config, { now = Date.now(), historyLimit = 20 } = {}) {
  const configView = {
    outingEnabled: config.outingEnabled !== false,
    outingWindowStart: config.outingWindowStart,
    outingWindowEnd: config.outingWindowEnd,
    outingDeepenWeight: config.outingDeepenWeight,
    outingRandomSource: config.outingRandomSource,
    outingTrendSources: Array.isArray(config.outingTrendSources) ? config.outingTrendSources : [],
    outingSuggestEnabled: config.outingSuggestEnabled === true,
    outingSearchProvider: config.outingSearchProvider,
    outingMaxPerDay: config.outingMaxPerDay,
    outingStaleMinutes: config.outingStaleMinutes,
    outingMaxChars: config.outingMaxChars,
    outingBudgetEnabled: config.outingBudgetEnabled !== false,
    outingBudgetPerDayCny: config.outingBudgetPerDayCny,
    outingBudgetPerTripCny: config.outingBudgetPerTripCny,
    outingUnpricedTokenCap: config.outingUnpricedTokenCap,
    outingCustomUrl: config.outingCustomUrl ?? '',
    outingCustomJsonPath: config.outingCustomJsonPath ?? '',
    outingCustomHeader: config.outingCustomHeader ?? '',
    outingCustomTimeoutMs: config.outingCustomTimeoutMs,
  }
  if (typeof config.taHome !== 'string' || !config.taHome || !isTaHome(config.taHome)) {
    return {
      initialized: false,
      config: configView,
      today: { date: todayText(config), count: 0, limit: config.outingMaxPerDay, active: null, plan: null },
      budget: {
        enabled: config.outingBudgetEnabled !== false,
        currency: budgetCurrency(config),
        perDay: config.outingBudgetPerDayCny,
        perTrip: config.outingBudgetPerTripCny,
        spentToday: 0,
        remainingToday: config.outingBudgetEnabled !== false ? config.outingBudgetPerDayCny : null,
        activeSpent: 0,
        activeLimit: null,
        limitForNextTrip: config.outingBudgetEnabled !== false ? config.outingBudgetPerTripCny : null,
        unpricedTurns: 0,
        hasUnpriced: false,
        active: null,
      },
      history: [],
    }
  }
  const state = readOutingState(config)
  let plan = readPlan(config, { now })
  if (!plan) {
    try {
      plan = ensurePlan(config, { now })
    } catch {
      // 只读家或 state 不可写时，GET 仍应返回可读状态，而不是 500。
      plan = null
    }
  }
  const budget = outingBudgetStatus(config, { active: state.active })
  const history = readHistory(config).slice(0, Math.max(1, historyLimit))
  return {
    initialized: true,
    config: configView,
    today: {
      date: state.day,
      count: state.count,
      limit: config.outingMaxPerDay,
      active: state.active ? { ...state.active } : null,
      activeStale: Boolean(state.active) && !isActiveFresh(state.active, now, config),
      plan: planSummary(plan),
    },
    budget: {
      ...budget,
      active: state.active
        ? { spentCny: state.active.spentCny, limitCny: state.active.budgetLimitCny }
        : null,
    },
    history,
  }
}

export { writeAbortRecord, writeOutingRecord }
