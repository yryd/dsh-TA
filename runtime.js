import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { cleanupOutings } from './life.js'
import { localHourMinute, todayText, writeAtomic } from './storage.js'
import { JURISDICTION_PROMPT, REVIEW_PROMPT, REVIEW_TITLE } from './prompts.js'

export async function ensureReviewSchedule(ctx, config) {
  const schedule = ctx.get?.('schedule')
  if (!schedule?.list || !schedule?.create) return
  try {
    const page = await schedule.list({ active: true })
    if ((page.items ?? []).some(item => item.title === REVIEW_TITLE)) return
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: config.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(tomorrow).replaceAll('-', '')
    await schedule.create({
      title: REVIEW_TITLE,
      prompt: REVIEW_PROMPT,
      timing: {
        kind: 'rrule',
        rrule: `DTSTART;TZID=${config.timezone}:${date}T230000\nRRULE:FREQ=DAILY`,
      },
      target: {
        kind: 'new_once',
        create: { cwd: config.taHome, agentPreset: 'ta-review' },
      },
    })
  } catch {
    /* schedule service may be unavailable in a reduced profile */
  }
}

export function startDreamClock(ctx, config) {
  const marker = resolve(config.taHome, 'state/dream-last.json')
  const timer = setInterval(() => {
    if (!config.dreamEnabled || localHourMinute(config) !== '22:30') return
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
  if (typeof ctx.effect !== 'function') {
    clearInterval(timer)
    return
  }
  ctx.effect(() => () => clearInterval(timer), 'dsh-ta.dreamClock')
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
  const tick = async () => {
    if (!config.heartbeatEnabled || busy) return
    const clock = localHourMinute(config)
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
      const created = await controller.create({ cwd: config.taHome, agentPreset: 'ta' })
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
          text: '这是 Ta 的心跳。先读 inbox/；如果不需要行动，输出 NO_REPLY；如果有需要，处理并最多用 ta_say 对博士说一句。不要汇报系统状态。',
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
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => clearInterval(timer), 'dsh-ta.heartbeat')
  } else {
    clearInterval(timer)
  }
}

export function startOutingCleanup(ctx, config) {
  const marker = resolve(config.taHome, 'state/cleanup-last.json')
  const timer = setInterval(() => {
    if (!config.outingCleanupEnabled || localHourMinute(config) !== '02:00') return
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
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => clearInterval(timer), 'dsh-ta.outingCleanup')
  } else {
    clearInterval(timer)
  }
}

export function startJurisdictionOuting(ctx, config) {
  const marker = resolve(config.taHome, 'state/jurisdiction-outing.json')
  let busy = false
  const timer = setInterval(() => {
    if (!config.jurisdictionOutingEnabled || busy || localHourMinute(config) !== config.jurisdictionOutingTime) return
    const today = todayText(config)
    try {
      if (JSON.parse(readFileSync(marker, 'utf8'))?.date === today) return
    } catch {
      /* no marker */
    }
    const controller = ctx.get('sessionController')
    if (!controller?.create || !controller?.resolveAgent) return
    busy = true
    void (async () => {
      const created = await controller.create({ cwd: config.taHome, agentPreset: 'ta' })
      const sessionId = created?.sessionId ?? created?.value?.sessionId
      if (!sessionId) return
      recordInternalSession(config, sessionId, 'outing')
      writeAtomic(marker, JSON.stringify({ date: today, sessionId: String(sessionId) }) + '\n')
      const resolved = await controller.resolveAgent(sessionId)
      if (!resolved?.agent) return
      await resolved.agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: JURISDICTION_PROMPT }],
        source: { kind: 'ta-life', form: 'notice', summary: '辖区查看' },
      })
    })().catch(() => {}).finally(() => { busy = false })
  }, 60_000)
  timer.unref?.()
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => clearInterval(timer), 'dsh-ta.jurisdictionOuting')
  } else {
    clearInterval(timer)
  }
}

