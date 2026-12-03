/**
 * dsh-ta: Ta's DSH adapter.
 *
 * Host half: identity, gates, capture, review, outings, jurisdiction reads,
 * and the settings surface shared with the client half.
 */

import { resolve } from 'node:path'
import { Capture } from './memory/capture.js'
import { Outbox } from './memory/outbox.js'
import { disposeAgent, releaseReviewForSession, syncAgent } from './tools.js'
import { moodLine } from './life.js'
import { internalSessionIds, recordSessionMap } from './storage.js'
import { isTaSession } from './gates.js'
import { identityText } from './identity.js'
import { normalizeConfig } from './config.js'
import { sendAutoMemory } from './reme.js'
import { ensureReviewSchedule, startDreamClock, startHeartbeat, startJurisdictionOuting, startOutingCleanup } from './runtime.js'
import { MEMORY_GUIDANCE } from './prompts.js'
import { UsageLedger } from './usage/ledger.js'
import { mountStickerRoute } from './stickers/serve.js'
import { mountUsageRoute } from './usage/serve.js'
import { stickerGuidance } from './stickers/select.js'

export { Config, normalizeConfig } from './config.js'
export { realPath, todayText, withinHome, writeAtomic } from './storage.js'
export { isTaSession } from './gates.js'
export { identityText } from './identity.js'
export { readJurisdictionSession, recentConversations, recentJurisdiction, visitJurisdiction } from './jurisdiction.js'
export { addNote, cleanupOutings, finishOuting, moodLine, readMood, setMood, startOuting } from './life.js'
export { aggregateUsage, usageCsv } from './usage/aggregate.js'

export const name = 'dsh-ta'
export const inject = ['systemPrompt', 'agentPresets', 'agents']

export function apply(ctx, input = {}) {
  const config = normalizeConfig(input)

  if (typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (settingsCtx) => {
      const settings = settingsCtx.get?.('settings')
      if (typeof settings?.configure !== 'function') return
      try {
        ctx.effect(
          () => settings.configure({ auto: false }, ctx.fiber),
          'dsh-ta settings presentation',
        )
      } catch {
        /* settings is optional */
      }
    })
  }

  ctx.systemPrompt.section({
    name: 'ta-identity',
    order: 10,
    interpolate: false,
    text: (context) => identityText(ctx, context?.session, config),
  })

  ctx.systemPrompt.section({
    name: 'ta-memory-guidance',
    order: 20,
    interpolate: false,
    text: (context) => isTaSession(ctx, context?.session, config) ? MEMORY_GUIDANCE : '',
  })

  ctx.systemPrompt.section({
    name: 'ta-sticker-guidance',
    order: 35,
    interpolate: false,
    text: (context) => {
      if (!isTaSession(ctx, context?.session, config)) return ''
      let preset
      try {
        preset = ctx.agentPresets?.presetForSession?.(context.session)
      } catch {
        preset = undefined
      }
      return preset === 'ta' ? stickerGuidance(config) : ''
    },
  })

  ctx.systemPrompt.section({
    name: 'ta-mood',
    order: 30,
    interpolate: false,
    text: (context) => isTaSession(ctx, context?.session, config) ? moodLine(config) : '',
  })

  ctx.on('agent/created', ({ agent }) => {
    try { syncAgent(ctx, agent, config) } catch { /* never fail the host for an adapter */ }
  })

  ctx.on('agent-preset/selected', (sessionId) => {
    try {
      const agent = ctx.agents.get(sessionId)
      if (agent) syncAgent(ctx, agent, config)
    } catch { /* never fail the host for an adapter */ }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    disposeAgent(config, agent)
  })

  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/end') releaseReviewForSession(config, session)
  })

  try {
    const key = Symbol.for('dsh-ta.capture')
      globalThis[key]?.dispose?.()
      const outbox = new Outbox(resolve(config.taHome, config.outboxDir))
      const capture = new Capture({
        config,
        outbox,
        send: batch => sendAutoMemory(config, batch),
        shouldCapture: session => {
          if (!config.captureEnabled || !isTaSession(ctx, session, config)) return false
          let preset
          try {
            preset = ctx.agentPresets?.presetForSession?.(session)
          } catch {
            return false
          }
          if (preset !== 'ta') return false
          return !internalSessionIds(config).has(String(session.id))
        },
        onSession: (dshSessionId, remeSessionId) => recordSessionMap(config, dshSessionId, remeSessionId),
      })
      globalThis[key] = capture
      capture.start()
      ctx.on('session/event', (session, event) => {
        try { capture.handle(session, event) } catch { /* adapter diagnostics must not stop sessions */ }
      })
      ctx.on('session/disposed', session => {
        try { capture.handle(session, { type: 'session/disposed' }) } catch { /* noop */ }
      })
  } catch {
    /* capture is optional; identity/tools must still load */
  }

  try { mountStickerRoute(ctx, config) } catch { /* sticker route optional */ }
  try { mountUsageRoute(ctx, config) } catch { /* usage route optional */ }

  try {
    const ledger = new UsageLedger({ ctx, config })
    ledger.start()
    ctx.on('session/event', (session, event) => {
      try { ledger.handle(session, event) } catch { /* usage must not stop turns */ }
    })
  } catch {
    /* usage accounting is optional */
  }

  if (config.reviewScheduleEnabled) {
    void ensureReviewSchedule(ctx, config).catch(() => {})
  }
  for (const start of [startDreamClock, startHeartbeat, startOutingCleanup, startJurisdictionOuting]) {
    try {
      start(ctx, config)
    } catch {
      /* each timer is optional */
    }
  }

  // HMR/reload: agents that already exist never emit agent/created again.
  try {
    for (const agent of ctx.agents.list()) syncAgent(ctx, agent, config)
  } catch { /* never fail the host for an adapter */ }

}
