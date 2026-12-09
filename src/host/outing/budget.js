/**
 * 出门金额预算：复用 usage/pricing + state/usage/<日期>.jsonl。
 *
 * - pre-flight：当天 outing 花费 + 当前 active 实时花费，得到本次可用额度；
 * - in-flight：只挂在内部出门会话上，按 assistant step 的 usage 累计；
 * - 达到上限：取消本轮，并写中止记录（没有 finish 时不伪造内容）。
 */

import { aggregateUsage } from '../usage/aggregate.js'
import { calculateCost, loadPricing } from '../usage/pricing.js'
import { todayText } from '../storage/index.js'
import { clearHiddenSeeds, consumePlanKeyword, markPlanFinished, readPlan } from './plan.js'
import { appendHistory } from './history.js'
import { writeAbortRecord } from './record.js'
import {
  activeForSession, clearActive, markActiveSpent, readOutingActive,
} from './state.js'

const TOKEN_KEYS = ['uncachedInput', 'cacheRead', 'cacheWrite', 'output']

export function budgetCurrency(config) {
  if (typeof config?.taHome !== 'string' || !config.taHome) return 'CNY'
  return loadPricing(config).currency ?? 'CNY'
}

function totalTokens(tokens) {
  return TOKEN_KEYS.reduce((sum, key) => sum + (Number(tokens?.[key]) || 0), 0)
}

/** 当天已写入账本的 outing 花费与 token。 */
export function todayOutingUsage(config, { date = todayText(config) } = {}) {
  const aggregate = aggregateUsage(config, { from: date, to: date })
  const outing = aggregate.byCategory?.outing
  if (!outing) return { costCny: 0, tokens: 0, turns: 0, unpricedTurns: 0, hasUnpriced: false }
  return {
    costCny: Number.isFinite(outing.costCny) ? outing.costCny : 0,
    tokens: totalTokens(outing.tokens),
    turns: outing.turns ?? 0,
    unpricedTurns: outing.unpricedTurns ?? 0,
    hasUnpriced: (outing.unpricedTurns ?? 0) > 0,
  }
}

/**
 * 今日预算摘要。active 的实时花费来自 state/outing.json 的 spentCny；
 * 当前 turn 尚未写入账本，所以必须加上它。
 */
export function outingBudgetStatus(config, { date = todayText(config), active = readOutingActive(config) } = {}) {
  const enabled = config.outingBudgetEnabled !== false
  const perDay = Number(config.outingBudgetPerDayCny)
  const perTrip = Number(config.outingBudgetPerTripCny)
  const records = todayOutingUsage(config, { date })
  const activeSpent = active && active.date === date ? Number(active.spentCny) || 0 : 0
  const spentToday = records.costCny + activeSpent
  const remainingToday = enabled ? Math.max(0, perDay - spentToday) : null
  const limitForNextTrip = enabled ? Math.min(perTrip, remainingToday) : null
  return {
    enabled,
    currency: budgetCurrency(config),
    perDay,
    perTrip,
    spentToday,
    remainingToday,
    activeSpent,
    activeLimit: active?.budgetLimitCny ?? null,
    limitForNextTrip,
    unpricedTurns: records.unpricedTurns,
    hasUnpriced: records.hasUnpriced,
  }
}

/** 自动/手动开始前的可用额度；enabled=false 时 limitCny=null 表示不限制。 */
export function preflightBudget(config, { date = todayText(config), active = readOutingActive(config) } = {}) {
  const status = outingBudgetStatus(config, { date, active })
  if (!status.enabled) return { ok: true, limitCny: null, status }
  const limitCny = status.limitForNextTrip
  return {
    ok: Number.isFinite(limitCny) && limitCny > 0,
    limitCny: Number.isFinite(limitCny) ? limitCny : 0,
    status,
    reason: status.perDay <= status.spentToday ? 'daily-budget' : 'trip-budget',
  }
}

/**
 * 实时 monitor：外部在 runner 创建内部出门会话时构造，session/event 转给它。
 * 只关心本会话的 assistant/message usage；不会硬停普通聊天里的出门工具。
 */
export class OutingBudgetMonitor {
  constructor({
    config, sessionId, tripId, limitCny = null, tokenCap = null,
    onExceeded, logger, now = () => Date.now(),
  } = {}) {
    this.config = config
    this.sessionId = String(sessionId ?? '')
    this.tripId = tripId ?? null
    this.limitCny = Number.isFinite(limitCny) ? limitCny : null
    this.tokenCap = Number.isFinite(tokenCap) ? tokenCap : null
    this.onExceeded = onExceeded
    this.logger = logger
    this.now = now
    this.pricing = loadPricing(config)
    this.costCny = 0
    this.tokens = 0
    this.unpricedTokens = 0
    this.hasPriced = false
    this.triggered = false
    this.disposed = false
  }

  handle(session, event) {
    if (this.disposed || this.triggered) return
    if (!this.sessionId || String(session?.id ?? '') !== this.sessionId) return
    if (event?.type !== 'assistant/message') return
    const data = event.data ?? {}
    const usage = data.usage ?? data.message?.usage
    if (!usage) return
    const model = data.message?.source?.model ?? data.source?.model ?? data.model ?? 'unknown'
    const step = {
      uncachedInput: Number(usage.inputTokens) || 0,
      cacheRead: Number(usage.cacheReadTokens) || 0,
      cacheWrite: Number(usage.cacheWriteTokens) || 0,
      output: Number(usage.outputTokens) || 0,
    }
    const stepTokens = totalTokens(step)
    this.tokens += stepTokens
    const cost = calculateCost(step, model, this.pricing)
    if (Number.isFinite(cost)) {
      this.costCny += cost
      this.hasPriced = true
    } else {
      this.unpricedTokens += stepTokens
    }
    try {
      let tripId = this.tripId
      if (!tripId) {
        const active = activeForSession(this.config, this.sessionId)
        if (active) tripId = active.id
      }
      if (tripId) {
        this.tripId = tripId
        markActiveSpent(this.config, tripId, this.costCny, { nowMs: this.now() })
      }
    } catch {
      /* 写状态失败不能中断会话 */
    }
    if (this.limitCny !== null && this.costCny >= this.limitCny) {
      this.trigger('exceeded')
      return
    }
    if (!this.hasPriced && this.tokenCap !== null && this.unpricedTokens >= this.tokenCap) {
      this.trigger('token-cap')
    }
  }

  trigger(status) {
    if (this.triggered) return
    this.triggered = true
    try {
      void this.onExceeded?.({
        status,
        costCny: this.costCny,
        tokens: this.tokens,
        unpricedTokens: this.unpricedTokens,
      })
    } catch (error) {
      this.logger?.warn?.(`[dsh-ta] 出门预算处理失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  summary() {
    return {
      costCny: this.costCny,
      tokens: this.tokens,
      unpricedTokens: this.unpricedTokens,
      status: this.triggered ? 'stopped' : 'running',
    }
  }

  dispose() {
    this.disposed = true
  }
}

/**
 * 预算/取消导致没有 finish：写中止记录、更新 history、清 active、标记计划。
 */
export function abortActiveOuting(config, {
  trip, sessionId, status = 'exceeded', costCny = 0, budgetLimitCny = null, reason,
} = {}) {
  const active = readOutingActive(config)
  if (!active || (trip?.id && active.id !== trip.id)) return null
  if (sessionId && active.sessionId !== String(sessionId)) return null
  const finishedAt = new Date().toISOString()
  const actualCost = Math.max(Number(costCny) || 0, Number(active.totalCostCny) || 0)
  const relative = writeAbortRecord(config, active, {
    sessionId,
    finishedAt,
    costCny: actualCost,
    budgetLimitCny: budgetLimitCny ?? active.budgetLimitCny,
    budgetStatus: status,
    reason: reason ?? (status === 'token-cap' ? '本次出门在未定价模型的 token 上限处中止' : '本次出门在金额上限处中止'),
  })
  appendHistory(config, {
    date: active.date,
    keyword: active.keyword,
    mode: active.mode,
    source: active.source,
    seedSource: active.seedSource,
    path: relative,
    followup: '',
    costCny: actualCost,
    budgetStatus: status,
    id: `outing:${active.id}`,
  })
  clearActive(config, active.id)
  const plan = readPlan(config)
  if (active.source === 'jurisdiction') return relative
  if (plan?.status === 'running' && active.source !== 'jurisdiction') {
    markPlanFinished(config, 'budget-exceeded', {
      reason: status,
      ...(Number.isSafeInteger(active.inputVersion) ? { inputVersion: active.inputVersion } : {}),
    })
  } else if (plan) {
    const sameInput = !Number.isSafeInteger(active.inputVersion)
      || Number(plan.inputVersion) === Number(active.inputVersion)
    if (sameInput && plan.hiddenSeeds?.length > 0) clearHiddenSeeds(config, { touch: false })
    if (sameInput && active.source === 'given') {
      consumePlanKeyword(config, {
        keyword: active.keyword,
        ...(Number.isSafeInteger(active.inputVersion) ? { version: active.inputVersion } : {}),
      })
    }
  }
  return relative
}
