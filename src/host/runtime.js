import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { cleanupOutings, clearActive, isActiveFresh, readOutingActive } from './state/index.js'
import { localClockText, todayText, writeAtomic } from './storage/index.js'
import { jurisdictionScene } from './scenes.js'
import { composeChatScene } from './scenes.js'
import { readMaintenanceLock } from './maintenance/lock.js'
import { preflightBudget } from './outing/index.js'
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

export function startJurisdictionOuting(ctx, config) {
  const marker = resolve(config.taHome, 'state/jurisdiction-outing.json')
  let busy = false
  let stopped = false
  const timer = setInterval(() => {
    if (stopped || !config.jurisdictionOutingEnabled || busy || !Array.isArray(config.jurisdictions) || config.jurisdictions.length === 0 || localClockText(config) !== config.jurisdictionOutingTime) return
    const today = todayText(config)
    try {
      if (JSON.parse(readFileSync(marker, 'utf8'))?.date === today) return
    } catch {
      /* no marker */
    }
    // 已有出门或回顾在跑时不抢 active，避免辖区 finish 结算到别的 trip；陈旧 active 先清。
    const active = readOutingActive(config)
    if (active) {
      if (isActiveFresh(active, Date.now(), config)) return
      clearActive(config, active.id)
    }
    if (readMaintenanceLock(config)) return
    if (!preflightBudget(config).ok) return
    const controller = ctx.get('sessionController')
    if (!controller?.create || !controller?.resolveAgent) return
    busy = true
    void (async () => {
      if (stopped) return
      const created = await controller.create({ cwd: config.taHome, agentPreset: 'ta' })
      if (stopped) return
      const sessionId = created?.sessionId ?? created?.value?.sessionId
      if (!sessionId) return
      recordInternalSession(config, sessionId, 'jurisdiction')
      writeAtomic(marker, JSON.stringify({ date: today, sessionId: String(sessionId) }) + '\n')
      const resolved = await controller.resolveAgent(sessionId)
      if (!resolved?.agent) return
      await resolved.agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: jurisdictionScene(config) }],
        source: { kind: 'ta-life', form: 'notice', summary: '辖区查看' },
      })
    })().catch(() => {}).finally(() => { busy = false })
  }, 60_000)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
