/**
 * dsh-ta: Ta's DSH adapter.
 *
 * Host half: identity, gates, capture, review, outings, jurisdiction reads,
 * settings/lifecycle API, and the settings surface shared with the client half.
 */

import { existsSync } from 'node:fs'
import { disposeAgent, syncAgent } from './tools.js'
import { moodLine } from './life.js'
import { capabilityText, identityText, personaText } from './identity.js'
import { normalizeConfig } from './config.js'
import { isTaSession } from './gates.js'
import { migrateHome } from './settings/migration.js'
import { createLifecycleQueue } from './settings/lifecycle.js'
import { mountSettingsRoutes } from './settings/routes.js'
import { RuntimeManager } from './runtime-manager.js'
import { IM_GUIDANCE, memoryGuidanceText } from './prompts.js'
import { isImSession } from './identity.js'
import { UsageLedger } from './usage/ledger.js'
import { mountStickerRoute } from './stickers/serve.js'
import { mountUsageRoute } from './usage/serve.js'
import { stickerGuidance } from './stickers/select.js'

export { Config, normalizeConfig } from './config.js'
export { realPath, todayText, withinHome, writeAtomic } from './storage.js'
export { isTaSession } from './gates.js'
export { capabilityText, coreFileSummary, identityText, isImSession, personaText } from './identity.js'
export { readJurisdictionSession, recentConversations, recentJurisdiction, visitJurisdiction } from './jurisdiction.js'
export {
  addNote, appendAppraisal, appraisalCountForDay, cleanupOutings, finishOuting, moodLine,
  readAppraisals, readMood, recordFeel, setMood, startOuting, writeMood,
} from './life.js'
export { aggregateUsage, usageCsv } from './usage/aggregate.js'
export { ensureHome, readHomeMarker } from './settings/home.js'
export { readPersona, writePersona, writePersonaField } from './settings/persona.js'
export { readStatus } from './settings/status.js'
export { readMigrationState, migrateHome } from './settings/migration.js'
export { imModeFor } from './settings/im.js'
export { readImState } from './settings/im.js'
export { initializeHome, reincarnate } from './settings/lifecycle.js'
export { RuntimeManager } from './runtime-manager.js'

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
    name: 'ta-persona',
    order: 10,
    interpolate: false,
    text: (context) => personaText(ctx, context?.session, config),
  })

  ctx.systemPrompt.section({
    name: 'ta-capability',
    order: 15,
    interpolate: false,
    text: (context) => capabilityText(ctx, context?.session, config),
  })

  ctx.systemPrompt.section({
    name: 'ta-memory',
    order: 20,
    interpolate: false,
    text: (context) => isTaSession(ctx, context?.session, config) ? memoryGuidanceText(config) : '',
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

  ctx.systemPrompt.section({
    name: 'ta-im',
    order: 40,
    interpolate: false,
    text: (context) => {
      if (!isTaSession(ctx, context?.session, config)) return ''
      return isImSession(config, context.session) ? IM_GUIDANCE : ''
    },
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

  // Runtime owns Capture, Outbox and every timer that is bound to TA_HOME. A
  // lifecycle operation stops it, changes the config, then starts a new one.
  const runtime = new RuntimeManager({ ctx, config, logger: ctx.logger })
  try { runtime.start() } catch { /* identity/tools must still load */ }
  ctx.on('session/event', (session, event) => {
    try { runtime.handle(session, event) } catch { /* adapter diagnostics must not stop sessions */ }
  })
  ctx.on('session/disposed', session => {
    try { runtime.handleDispose(session) } catch { /* noop */ }
  })
  if (typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => runtime.stop(), 'dsh-ta runtime')
    } catch {
      /* runtime still works until process exit */
    }
  }

  const host = {
    ctx,
    config,
    runtime,
    lifecycle: { operation: null },
    queue: createLifecycleQueue(),
    logger: ctx.logger,
  }
  try { mountSettingsRoutes(ctx, config, host) } catch { /* settings API optional */ }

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

  // 0.4：旧回顾日程只清理、不再创建；迁移在新家/旧家启动时 best-effort 执行。
  if (existsSync(config.taHome)) {
    void migrateHome({ config, ctx, logger: ctx.logger }).catch(() => {})
  }

  // HMR/reload: agents that already exist never emit agent/created again.
  try {
    for (const agent of ctx.agents.list()) syncAgent(ctx, agent, config)
  } catch { /* never fail the host for an adapter */ }
}
