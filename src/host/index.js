/**
 * dsh-ta: Ta's DSH adapter.
 *
 * Host half wiring: persona/capability prompt sections, tools, capture/runtime,
 * maintenance engine, and the settings/lifecycle API.
 */

import { disposeAgent, syncAgent } from './tools/index.js'
import { moodLine } from './state/index.js'
import { capabilityText, personaText } from './identity.js'
import { normalizeConfig } from './config.js'
import { isTaSession } from './gates.js'
import { createLifecycleQueue } from './settings/lifecycle.js'
import { mountSettingsRoutes } from './settings/http.js'
import { RuntimeManager } from './runtime-manager.js'
import { MaintenanceSessionWatcher } from './maintenance/session-watcher.js'
import { IM_GUIDANCE, memoryGuidanceText } from './prompts.js'
import { isImSession } from './identity.js'
import { UsageLedger } from './usage/ledger.js'
import { mountStickerRoute } from './stickers/serve.js'
import { mountUsageRoute } from './usage/serve.js'
import { stickerGuidance } from './stickers/select.js'

export { Config } from './config.js'

export const name = 'dsh-ta'
export const inject = ['systemPrompt', 'agentPresets', 'agents']

export function apply(ctx, input = {}) {
  const config = normalizeConfig(input)
  let runtime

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
    try { if (runtime) syncAgent(ctx, agent, config, runtime) } catch { /* never fail the host for an adapter */ }
  })

  ctx.on('agent-preset/selected', (sessionId) => {
    try {
      const agent = ctx.agents.get(sessionId)
      if (agent && runtime) syncAgent(ctx, agent, config, runtime)
    } catch { /* never fail the host for an adapter */ }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    disposeAgent(config, agent)
  })

  // Runtime owns Capture, Outbox and every timer that is bound to TA_HOME. A
  // lifecycle operation stops it, changes the config, then starts a new one.
  runtime = new RuntimeManager({ ctx, config, logger: ctx.logger })
  try { runtime.start() } catch { /* identity/tools must still load */ }
  const watcher = new MaintenanceSessionWatcher({ ctx, config, logger: ctx.logger })
  try { watcher.start() } catch { /* 恢复清理失败不影响主流程 */ }
  ctx.on('session/event', (session, event) => {
    try { runtime.handle(session, event) } catch { /* adapter diagnostics must not stop sessions */ }
    try { watcher.handle(session, event) } catch { /* cleanup must not stop sessions */ }
  })
  ctx.on('session/disposed', session => {
    try { runtime.handleDispose(session) } catch { /* noop */ }
  })
  // schedule 服务可能晚于本插件就绪；就绪后把维护触发切到官方 schedule。
  if (typeof ctx.inject === 'function') {
    try { ctx.inject(['schedule'], () => { try { runtime.attachSchedule?.() } catch { /* fallback timer */ } }) } catch { /* optional */ }
  }
  if (typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        watcher.dispose()
        runtime.stop()
      }, 'dsh-ta runtime')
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


  // HMR/reload: agents that already exist never emit agent/created again.
  try {
    for (const agent of ctx.agents.list()) syncAgent(ctx, agent, config, runtime)
  } catch { /* never fail the host for an adapter */ }
}
