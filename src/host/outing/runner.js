/**
 * 出门会话 runner：创建内部 ta 会话、发送 scene、挂预算 monitor。
 *
 * 自动计划与「现在出门」共用这里；普通聊天里的 ta_outing_* 不经过这里，
 * 因此不会被硬停。
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage/index.js'
import { isTaHome } from '../settings/home.js'
import { outingScene } from '../scenes.js'
import { readMaintenanceLock } from '../maintenance/lock.js'
import { generateSeedCandidates } from './seeds/index.js'
import { recentOutings } from './history.js'
import { readTaskProfile } from '../tasks/profiles.js'
import {
  ensurePlan, markPlanFinished, markPlanRunning, planAtReached, planWindowEnded, readPlan,
  resolveDirection, updatePlan,
} from './plan.js'
import { OutingBudgetMonitor, preflightBudget } from './budget.js'
import {
  abortOuting, bindOutingSession, clearActive, clearHiddenSeeds, consumePlanKeyword,
  isActiveFresh, readOutingActive, readOutingState, releaseOutingReservation,
  reserveOuting, resetActiveSpent, updateOutingReservation,
} from './index.js'
import { staleMs } from './state.js'

export function outingError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

let creatingSession = false

function recordInternalSession(config, sessionId, purpose = 'outing') {
  try {
    const path = resolve(config.taHome, config.internalSessions || 'state/internal-sessions.json')
    let value = {}
    try {
      value = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      value = {}
    }
    const next = Array.isArray(value)
      ? Object.fromEntries(value.map(id => [String(id), 'other']))
      : { ...(value && typeof value === 'object' ? value : {}) }
    next[String(sessionId)] = String(purpose)
    writeAtomic(path, JSON.stringify(next, null, 2) + '\n')
  } catch {
    /* 会话仍能跑；capture/cleanup 可能漏掉这个 id */
  }
}

function assertHome(config) {
  if (typeof config.taHome !== 'string' || !config.taHome) {
    throw outingError('OUTING_HOME_UNINITIALIZED', 'TA 的家尚未初始化')
  }
  try {
    if (!isTaHome(config.taHome)) throw new Error('missing marker')
  } catch {
    throw outingError('OUTING_HOME_UNINITIALIZED', 'TA 的家尚未初始化')
  }
}

async function createSession(ctx, config) {
  const controller = ctx?.get?.('sessionController')
  if (!controller?.create || !controller?.resolveAgent) {
    throw outingError('OUTING_SESSION_UNAVAILABLE', '会话服务不可用')
  }
  const created = await controller.create({ cwd: config.taHome, agentPreset: 'ta' })
  const sessionId = created?.sessionId ?? created?.value?.sessionId
  if (!sessionId) throw outingError('OUTING_SESSION_UNAVAILABLE', '无法创建出门会话')
  recordInternalSession(config, sessionId, 'outing')
  const resolved = await controller.resolveAgent(sessionId)
  const agent = resolved?.agent
  if (!agent) throw outingError('OUTING_SESSION_UNAVAILABLE', '无法启动出门会话')
  return { sessionId: String(sessionId), agent }
}

function watchBudget(ctx, config, { sessionId, limitCny, tokenCap, logger, onExceeded }) {
  const monitor = new OutingBudgetMonitor({
    config,
    sessionId,
    tripId: null,
    limitCny,
    tokenCap,
    logger,
    onExceeded: info => {
      void onExceeded(info, monitor).catch(() => {})
    },
  })
  let off
  try {
    off = ctx?.on?.('session/event', (session, event) => {
      monitor.handle(session, event)
      if (event?.type === 'turn/end' && String(session?.id ?? '') === sessionId) {
        // 本 turn 已写入 usage 账本，active 的实时花费归零，避免 pre-flight 重复计。
        try {
          resetActiveSpent(config, sessionId)
        } catch {
          /* 状态写失败不影响会话结束 */
        }
        monitor.dispose()
        if (typeof off === 'function') off()
      }
    })
  } catch {
    off = undefined
  }
  return {
    monitor,
    dispose: () => {
      monitor.dispose()
      if (typeof off === 'function') off()
    },
  }
}

async function startSceneSession(ctx, config, {
  scene, summary, limitCny, logger, onSession = null,
}) {
  if (creatingSession) throw outingError('OUTING_BUSY', '正在创建另一个出门会话')
  creatingSession = true
  try {
    const { sessionId, agent } = await createSession(ctx, config)
    if (typeof onSession === 'function') await onSession(sessionId)
    let budget
    const currentTrip = () => readOutingActive(config)
    const onExceeded = async (info) => {
      const active = currentTrip()
      try {
        agent.cancel({ kind: 'user' })
      } catch {
        /* 已结束 */
      }
      if (active) {
        try {
          abortOuting(config, {
            trip: active,
            sessionId,
            status: info.status,
            costCny: info.costCny,
            budgetLimitCny: active.budgetLimitCny,
          })
        } catch (error) {
          logger?.warn?.(`[dsh-ta] 写预算中止记录失败：${error instanceof Error ? error.message : String(error)}`)
        }
      } else {
        const plan = readPlan(config)
        if (plan?.status === 'running') {
          markPlanFinished(config, 'budget-exceeded', { reason: info.status })
        }
      }
      budget?.dispose()
    }
    budget = watchBudget(ctx, config, {
      sessionId,
      limitCny,
      tokenCap: limitCny === null ? null : config.outingUnpricedTokenCap,
      logger,
      onExceeded,
    })
    try {
      await agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: scene }],
        source: { kind: 'ta-life', form: 'notice', summary },
      })
    } catch (error) {
      budget.dispose()
      throw error
    }
    return { sessionId, budget }
  } finally {
    creatingSession = false
  }
}

function recentKeywords(config) {
  return recentOutings(config, 20).map(item => item.keyword).filter(Boolean)
}

async function expandRandom(config, { plan, direction, now, random, signal }) {
  if (direction.source !== 'random') return direction
  if (Array.isArray(direction.candidates) && direction.candidates.length > 0) {
    return { ...direction, seedSource: plan?.seedSource ?? 'mixed' }
  }
  const generated = await generateSeedCandidates(config, {
    count: 3,
    exclude: recentKeywords(config),
    now: typeof now === 'function' ? now() : now,
    random,
    signal,
  })
  if (!generated?.candidates?.length) {
    throw outingError('OUTING_SEEDS_UNAVAILABLE', '随机种子生成失败')
  }
  return {
    ...direction,
    candidates: generated.candidates,
    seedSource: generated.seedSource ?? 'mixed',
  }
}

/** 自动计划触发。调用方已检查 active/维护锁/预算。 */
export async function runScheduledOuting(ctx, config, {
  plan, now = () => Date.now(), random = Math.random, signal, logger,
} = {}) {
  assertHome(config)
  const nowMs = now()
  const current = plan ?? ensurePlan(config, { now: nowMs, random })
  const inputVersion = Number.isSafeInteger(current.inputVersion) ? current.inputVersion : 0
  let state = readOutingState(config)
  if (state.active) {
    if (isActiveFresh(state.active, nowMs, config)) {
      return { started: false, reason: 'active', sessionId: state.active.sessionId ?? null }
    }
    clearActive(config, state.active.id)
    state = readOutingState(config)
  }
  if (state.count >= config.outingMaxPerDay) {
    markPlanFinished(config, 'skipped', { reason: 'limit' })
    return { started: false, reason: 'limit' }
  }
  const preflight = preflightBudget(config, { active: state.active })
  if (!preflight.ok) {
    markPlanFinished(config, 'skipped', { reason: 'budget' })
    return { started: false, reason: 'budget' }
  }
  let direction = resolveDirection(config, current, { random })
  const limitCny = preflight.limitCny
  let reservation
  try {
    reservation = reserveOuting(config, {
      keyword: direction.keyword ?? (direction.mode === 'deepen' ? '深入探索' : '随机探索'),
      mode: direction.mode,
      source: direction.source,
      budgetLimitCny: limitCny,
      inputVersion,
    }, { nowMs, runId: randomUUID() })
  } catch (error) {
    if (error?.code === 'OUTING_ACTIVE') {
      return { started: false, reason: 'active' }
    }
    throw error
  }
  const trip = reservation.trip
  try {
    direction = await expandRandom(config, { plan: current, direction, now, random, signal })
    updateOutingReservation(config, trip.id, {
      keyword: direction.keyword ?? trip.keyword,
      mode: direction.mode,
      source: direction.source,
      ...(direction.seedSource ? { seedSource: direction.seedSource } : {}),
    })
    const historyCount = readTaskProfile(config, 'outing')?.profile?.historyCount ?? 3
    const history = direction.source === 'memory' ? recentOutings(config, historyCount) : []
    const scene = outingScene({
      mode: direction.mode,
      source: direction.source,
      keyword: direction.keyword,
      candidates: direction.candidates,
      history,
    }, config)
    const running = markPlanRunning(config, {
      mode: direction.mode,
      source: direction.source,
      keyword: direction.keyword ?? null,
      seedSource: direction.seedSource ?? (direction.source === 'memory' ? 'memory' : null),
      budgetLimitCny: limitCny,
      inputVersion,
    })
    const session = await startSceneSession(ctx, config, {
      scene,
      summary: '出门探索',
      limitCny,
      logger,
      onSession: sessionId => { bindOutingSession(config, trip.id, sessionId) },
    })
    // 成功接管后只消费一次；重复请求会看到同一个 active，不会重复计次。
    // 场景已经发出后，一次性输入的清理失败不能再回滚 active。
    try {
      if (direction.source === 'given') {
        consumePlanKeyword(config, { keyword: direction.keyword, version: inputVersion })
      } else if (direction.source === 'random') {
        clearHiddenSeeds(config, { touch: false, ifVersion: inputVersion })
      }
    } catch (error) {
      logger?.warn?.(`[dsh-ta] 出门一次性输入清理失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return { started: true, ...session, plan: running, direction, trip: readOutingActive(config) }
  } catch (error) {
    releaseOutingReservation(config, trip.id)
    markPlanFinished(config, 'failed', { reason: error instanceof Error ? error.message : String(error) })
    throw error
  }
}

/** 「现在出门」：不改变当天计划，但仍受 active/维护锁/次数/预算约束。 */
export async function runOutingNow(ctx, config, {
  keyword, mode, source, now = () => Date.now(), random = Math.random, signal, logger,
} = {}) {
  assertHome(config)
  const nowMs = now()
  let state = readOutingState(config)
  if (state.active) {
    const started = Date.parse(state.active.startedAt)
    if (Number.isFinite(started) && nowMs - started < staleMs(config)) {
      if (state.active.reserved === true && state.active.phase !== 'active') {
        throw outingError('OUTING_BUSY', '正在创建另一个出门会话')
      }
      throw outingError('OUTING_ACTIVE', `已有出门进行中：${state.active.keyword}`)
    }
    // 陈旧 active 先清掉，避免按钮被永久卡住。
    clearActive(config, state.active.id)
    state = readOutingState(config)
  }
  if (readMaintenanceLock(config)) throw outingError('OUTING_BUSY', '回顾正在运行，请稍后再出门')
  const runningPlan = readPlan(config)
  if (runningPlan?.status === 'running') {
    const planStarted = Date.parse(runningPlan.startedAt ?? '')
    if (!Number.isFinite(planStarted) || nowMs - planStarted < staleMs(config)) {
      throw outingError('OUTING_ACTIVE', '已有一个出门会话正在进行')
    }
  }
  if (state.count >= config.outingMaxPerDay) throw outingError('OUTING_LIMIT', '今天的出门次数已用完')
  const preflight = preflightBudget(config, { active: state.active })
  if (!preflight.ok) throw outingError('OUTING_BUDGET_EXHAUSTED', '今天的出门金额额度已用完')

  const planSnapshot = ensurePlan(config, { now: nowMs, random })
  const inputVersion = Number.isSafeInteger(planSnapshot.inputVersion) ? planSnapshot.inputVersion : 0
  const given = String(keyword ?? '').trim()
  let direction
  if (given) {
    direction = { mode: mode ?? 'explore', source: source ?? 'given', keyword: given, candidates: [] }
  } else {
    direction = resolveDirection(config, planSnapshot, { random })
  }
  let reservation
  try {
    reservation = reserveOuting(config, {
      keyword: direction.keyword ?? (direction.mode === 'deepen' ? '深入探索' : '随机探索'),
      mode: direction.mode,
      source: direction.source,
      budgetLimitCny: preflight.limitCny,
      inputVersion,
    }, { nowMs, runId: randomUUID() })
  } catch (error) {
    if (error?.code === 'OUTING_ACTIVE') {
      throw outingError('OUTING_BUSY', '正在创建另一个出门会话')
    }
    throw error
  }
  const trip = reservation.trip
  try {
    if (!given) {
      direction = await expandRandom(config, {
        plan: planSnapshot,
        direction,
        now: () => nowMs,
        random,
        signal,
      })
    }
    updateOutingReservation(config, trip.id, {
      keyword: direction.keyword ?? trip.keyword,
      mode: direction.mode,
      source: direction.source,
      ...(direction.seedSource ? { seedSource: direction.seedSource } : {}),
    })
    const historyCount = readTaskProfile(config, 'outing')?.profile?.historyCount ?? 3
    const history = direction.source === 'memory' ? recentOutings(config, historyCount) : []
    const scene = outingScene({
      mode: direction.mode,
      source: direction.source,
      keyword: direction.keyword,
      candidates: direction.candidates,
      history,
    }, config)
    // 手动/现在出门不改计划时刻与状态，只把本次额度快照进计划。
    try {
      updatePlan(config, {
        budgetLimitCny: preflight.limitCny,
        runningInputVersion: inputVersion,
        ...(direction.seedSource ? { seedSource: direction.seedSource } : {}),
      })
    } catch {
      /* 快照失败不影响会话 */
    }
    const session = await startSceneSession(ctx, config, {
      scene,
      summary: '出门探索',
      limitCny: preflight.limitCny,
      logger,
      onSession: sessionId => { bindOutingSession(config, trip.id, sessionId) },
    })
    try {
      if (direction.source === 'given') {
        consumePlanKeyword(config, { keyword: direction.keyword, version: inputVersion })
      } else if (direction.source === 'random') {
        clearHiddenSeeds(config, { touch: false, ifVersion: inputVersion })
      }
    } catch (error) {
      logger?.warn?.(`[dsh-ta] 出门一次性输入清理失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return { started: true, ...session, direction, trip: readOutingActive(config) }
  } catch (error) {
    releaseOutingReservation(config, trip.id)
    try {
      updatePlan(config, { runningInputVersion: null })
    } catch {
      /* 清理快照失败不改变原始错误 */
    }
    throw error
  }
}

/**
 * 每分钟检查一次自动计划。到点只触发一次；active/维护锁顺延；
 * 窗口结束仍未跑则当天跳过。
 */
export function startExplorationClock(ctx, config) {
  let busy = false
  let stopped = false
  const tick = async () => {
    if (stopped || busy) return
    if (typeof config.taHome !== 'string' || !config.taHome) return
    if (!isTaHome(config.taHome)) return
    busy = true
    try {
      const nowMs = Date.now()
      let state = readOutingState(config)
      if (state.active) {
        const started = Date.parse(state.active.startedAt)
        if (Number.isFinite(started) && nowMs - started >= staleMs(config)) {
          clearActive(config, state.active.id)
          state = readOutingState(config)
        } else {
          return
        }
      }
      if (config.outingEnabled === false) return
      if (readMaintenanceLock(config)) return
      const plan = ensurePlan(config, { now: nowMs })
      if (!plan) return
      if (plan.status === 'running') {
        if (!state.active) {
          const started = Date.parse(plan.startedAt ?? '')
          if (!Number.isFinite(started) || nowMs - started > staleMs(config)) {
            markPlanFinished(config, 'failed', { reason: 'stale-running' })
          }
        }
        return
      }
      if (plan.status !== 'planned') return
      if (!plan.at) return
      if (!planAtReached(config, plan, nowMs)) return
      if (planWindowEnded(config, plan, nowMs)) {
        markPlanFinished(config, 'skipped', { reason: 'window-ended' })
        return
      }
      state = readOutingState(config)
      if (state.count >= config.outingMaxPerDay) {
        markPlanFinished(config, 'skipped', { reason: 'limit' })
        return
      }
      const preflight = preflightBudget(config, { active: state.active })
      if (!preflight.ok) {
        markPlanFinished(config, 'skipped', { reason: 'budget' })
        return
      }
      await runScheduledOuting(ctx, config, { plan, now: () => nowMs, logger: ctx?.logger })
    } catch (error) {
      ctx?.logger?.warn?.(`[dsh-ta] 自动出门失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => { void tick().catch(() => {}) }, 60_000)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
