import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { cleanupOutings, clearActive, isActiveFresh, readOutingActive } from './state/index.js'
import { localClockText, todayText, writeAtomic } from './storage/index.js'
import { jurisdictionScene } from './scenes.js'
import { composeChatScene } from './scenes.js'
import { readMaintenanceLock } from './maintenance/lock.js'
import {
  bindOutingSession, preflightBudget, releaseOutingReservation, reserveOuting,
} from './outing/index.js'
export { startExplorationClock } from './outing/runner.js'

/**
 * Every timer starter returns its own cleanup function. RuntimeManager owns the
 * lifecycle so a home switch can stop all writers before the config changes.
 */

export function startDreamClock(ctx, config) {
  if (!config.remeEndpoint) return () => {}
  const marker = resolve(config.taHome, 'state/dream-last.json')
  let stopped = false
  const timer = setInterval(() => {
    if (stopped || !config.dreamEnabled || localClockText(config) !== '22:30') return
    const date = todayText(config)
    try {
      const last = JSON.parse(readFileSync(marker, 'utf8'))
      if (last?.date === date) return
    } catch {
      /* no marker yet */
    }
    try {
      writeAtomic(marker, JSON.stringify({ date, startedAt: new Date().toISOString() }) + '\n')
    } catch {
      return
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10 * 60 * 1000)
    void fetch(`${config.remeEndpoint}/auto_dream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ date, hint: '' }),
      signal: controller.signal,
    }).catch(() => {}).finally(() => clearTimeout(timeout))
  }, 30_000)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

function recordInternalSession(config, sessionId, purpose = 'other') {
  try {
    const path = resolve(config.taHome, config.internalSessions)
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
    /* heartbeat still runs; capture filter may miss this id */
  }
}

export function startHeartbeat(ctx, config) {
  const marker = resolve(config.taHome, 'state/heartbeat-last.json')
  let busy = false
  let stopped = false
  const tick = async () => {
    if (stopped || !config.heartbeatEnabled || busy) return
    const clock = localClockText(config)
    if (clock < config.heartbeatActiveStart || clock > config.heartbeatActiveEnd) return
    let last = 0
    try {
      last = Number(JSON.parse(readFileSync(marker, 'utf8'))?.at ?? 0)
    } catch {
      last = 0
    }
    if (Date.now() - last < 45 * 60 * 1000) return
    let inbox = []
    try {
      inbox = readdirSync(resolve(config.taHome, 'inbox'))
    } catch {
      inbox = []
    }
    if (inbox.length === 0) return
    const controller = ctx.get('sessionController')
    if (!controller?.create || !controller?.resolveAgent) return
    busy = true
    try {
      if (stopped) return
      const created = await controller.create({ cwd: config.taHome, agentPreset: 'ta' })
      if (stopped) return
      const sessionId = created?.sessionId ?? created?.value?.sessionId
      if (!sessionId) return
      recordInternalSession(config, sessionId, 'heartbeat')
      const resolved = await controller.resolveAgent(sessionId)
      const agent = resolved?.agent
      if (!agent) return
      await agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{
          type: 'text',
          text: composeChatScene(config, 'heartbeat'),
        }],
        source: { kind: 'ta-life', form: 'notice', summary: 'Ta 心跳' },
      })
      writeAtomic(marker, JSON.stringify({ at: Date.now(), sessionId: String(sessionId) }) + '\n')
    } catch {
      /* a heartbeat failure must not affect the host */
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

export function startOutingCleanup(ctx, config) {
  const marker = resolve(config.taHome, 'state/cleanup-last.json')
  let stopped = false
  const timer = setInterval(() => {
    if (stopped || !config.outingCleanupEnabled || localClockText(config) !== '02:00') return
    const today = todayText(config)
    try {
      if (JSON.parse(readFileSync(marker, 'utf8'))?.date === today) return
    } catch {
      /* no marker */
    }
    const removed = cleanupOutings(config)
    try {
      writeAtomic(marker, JSON.stringify({ date: today, removed }) + '\n')
    } catch {
      /* diagnostic only */
    }
  }, 60_000)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

function jurisdictionMarkerPath(config) {
  return resolve(config.taHome, 'state/jurisdiction-outing.json')
}

function readJurisdictionMarker(config) {
  try {
    const value = JSON.parse(readFileSync(jurisdictionMarkerPath(config), 'utf8'))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function writeJurisdictionMarker(config, value) {
  try {
    writeAtomic(jurisdictionMarkerPath(config), JSON.stringify(value, null, 2) + '\n')
  } catch {
    /* marker 只用于去重；写失败不能阻塞辖区会话 */
  }
}

const JURISDICTION_PENDING_MS = 2 * 60 * 1000

/**
 * 22:45 辖区的一次快照：marker 区分 pending / dispatched / failed / skipped。
 * 失败可在同一窗口内用同一 runId 重试；已 dispatch 的当天不再重复。
 */
export async function runJurisdictionTick(ctx, config, { nowMs = Date.now() } = {}) {
  if (config.jurisdictionOutingEnabled === false) return { started: false, reason: 'disabled' }
  if (!Array.isArray(config.jurisdictions) || config.jurisdictions.length === 0) {
    return { started: false, reason: 'no-jurisdiction' }
  }
  const today = todayText(config)
  const marker = readJurisdictionMarker(config)
  if (marker.date === today) {
    if (marker.status === 'dispatched') return { started: false, reason: 'already-dispatched' }
    if (marker.status === 'pending') {
      const pendingAt = Date.parse(marker.pendingAt ?? marker.at ?? '')
      if (!Number.isFinite(pendingAt) || nowMs - pendingAt < JURISDICTION_PENDING_MS) {
        return { started: false, reason: 'pending' }
      }
    }
  }
  // 已有出门或回顾在跑时不抢 active，避免辖区 finish 结算到别的 trip。
  const active = readOutingActive(config)
  if (active) {
    if (isActiveFresh(active, nowMs, config)) return { started: false, reason: 'active' }
    clearActive(config, active.id)
  }
  if (readMaintenanceLock(config)) return { started: false, reason: 'maintenance' }
  const preflight = preflightBudget(config)
  if (!preflight.ok) {
    writeJurisdictionMarker(config, {
      date: today, status: 'skipped', reason: 'budget', at: new Date(nowMs).toISOString(),
    })
    return { started: false, reason: 'budget' }
  }
  const controller = ctx.get('sessionController')
  if (!controller?.create || !controller?.resolveAgent) {
    return { started: false, reason: 'session-unavailable' }
  }
  const runId = marker.date === today && typeof marker.runId === 'string'
    ? marker.runId
    : randomUUID()
  let reservation
  try {
    reservation = reserveOuting(config, {
      keyword: '辖区',
      mode: 'explore',
      source: 'jurisdiction',
      budgetLimitCny: preflight.limitCny,
    }, { nowMs, runId })
  } catch (error) {
    writeJurisdictionMarker(config, {
      date: today, runId, status: 'failed', reason: error?.code ?? 'reserve',
      at: new Date(nowMs).toISOString(),
    })
    return { started: false, reason: error?.code ?? 'reserve', error }
  }
  const trip = reservation.trip
  let sessionId = marker.date === today && typeof marker.sessionId === 'string'
    ? marker.sessionId
    : ''
  writeJurisdictionMarker(config, {
    date: today,
    runId,
    status: 'pending',
    tripId: trip.id,
    ...(sessionId ? { sessionId } : {}),
    pendingAt: new Date(nowMs).toISOString(),
  })
  try {
    let agent = null
    if (sessionId) {
      const existing = await controller.resolveAgent(sessionId).catch(() => null)
      agent = existing?.agent ?? null
    }
    if (!agent) {
      const created = await controller.create({ cwd: config.taHome, agentPreset: 'ta' })
      sessionId = created?.sessionId ?? created?.value?.sessionId
      if (!sessionId) throw new Error('无法创建辖区会话')
      recordInternalSession(config, sessionId, 'jurisdiction')
      writeJurisdictionMarker(config, {
        date: today,
        runId,
        status: 'pending',
        tripId: trip.id,
        sessionId,
        pendingAt: new Date(nowMs).toISOString(),
      })
      const resolved = await controller.resolveAgent(sessionId)
      agent = resolved?.agent ?? null
    }
    if (!agent) throw new Error('无法启动辖区会话')
    bindOutingSession(config, trip.id, sessionId)
    await agent.followup({
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: jurisdictionScene(config) }],
      source: { kind: 'ta-life', form: 'notice', summary: '辖区查看' },
    })
    writeJurisdictionMarker(config, {
      date: today,
      runId,
      status: 'dispatched',
      tripId: trip.id,
      sessionId,
      dispatchedAt: new Date(nowMs).toISOString(),
    })
    return { started: true, sessionId, runId, tripId: trip.id }
  } catch (error) {
    releaseOutingReservation(config, trip.id)
    writeJurisdictionMarker(config, {
      date: today,
      runId,
      status: 'failed',
      tripId: trip.id,
      ...(sessionId ? { sessionId } : {}),
      reason: error instanceof Error ? error.message : String(error),
      at: new Date(nowMs).toISOString(),
    })
    ctx?.logger?.warn?.(`[dsh-ta] 辖区启动失败：${error instanceof Error ? error.message : String(error)}`)
    return { started: false, reason: 'failed', error }
  }
}

export function startJurisdictionOuting(ctx, config) {
  let busy = false
  let stopped = false
  const timer = setInterval(() => {
    if (
      stopped || busy
      || !config.jurisdictionOutingEnabled
      || !Array.isArray(config.jurisdictions)
      || config.jurisdictions.length === 0
      || localClockText(config) !== config.jurisdictionOutingTime
    ) return
    busy = true
    void runJurisdictionTick(ctx, config, { nowMs: Date.now() })
      .catch(() => {})
      .finally(() => { busy = false })
  }, 60_000)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
