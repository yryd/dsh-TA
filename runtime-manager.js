import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Capture } from './memory/capture.js'
import { Outbox } from './memory/outbox.js'
import { sendAutoMemory } from './reme.js'
import { isTaSession } from './gates.js'
import { internalSessionIds, recordSessionMap } from './storage.js'
import {
  startDreamClock, startHeartbeat, startJurisdictionOuting, startOutingCleanup,
} from './runtime.js'
import { MaintenanceEngine } from './maintenance/engine.js'

function isExistingDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function homeExists(config) {
  return typeof config.taHome === 'string' && config.taHome.length > 0 && isExistingDirectory(config.taHome)
}

/**
 * Owns everything that is bound to the current TA_HOME at runtime. A home
 * switch stops this instance before the config changes, then starts a new one.
 */
class RuntimeHandle {
  constructor({ ctx, config, logger }) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.homeAtStart = config.taHome
    this.capture = undefined
    this.engine = undefined
    this.cleanups = []
    this.disposed = false

    if (!homeExists(config)) return
    try {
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
      capture.start()
      this.capture = capture
    } catch (cause) {
      this.logger?.warn?.(`[dsh-ta] capture unavailable for ${config.taHome}: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
    for (const start of [startDreamClock, startHeartbeat, startOutingCleanup, startJurisdictionOuting]) {
      try {
        const cleanup = start(ctx, config)
        if (typeof cleanup === 'function') this.cleanups.push(cleanup)
      } catch (cause) {
        this.logger?.warn?.(`[dsh-ta] timer unavailable: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }
    // 维护引擎与 Capture/心跳共用同一次 runtime 生命周期：换家前先停它并等待 idle。
    try {
      if (config.maintenanceEnabled !== false) {
        this.engine = new MaintenanceEngine({ ctx, config, logger: this.logger })
        this.engine.start()
      }
    } catch (cause) {
      this.logger?.warn?.(`[dsh-ta] 维护引擎不可用：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }

  handle(session, event) {
    if (this.disposed) return
    try {
      this.capture?.handle(session, event)
    } catch {
      /* adapter diagnostics must not stop sessions */
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    try {
      this.capture?.dispose()
    } catch {
      /* capture cleanup is best effort */
    }
    this.capture = undefined
    try {
      this.engine?.stop()
    } catch {
      /* 停止失败不阻塞换家 */
    }
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        /* each timer cleanup is independent */
      }
    }
  }

  whenIdle() {
    try {
      return this.engine?.whenIdle() ?? Promise.resolve(null)
    } catch {
      return Promise.resolve(null)
    }
  }

  runMaintenanceNow(options) {
    return this.engine?.runNow(options) ?? { started: false, reason: 'disabled' }
  }

  maintenanceStatus() {
    return this.engine?.status() ?? null
  }
}

export class RuntimeManager {
  constructor({ ctx, config, logger }) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.current = undefined
  }

  get running() {
    return Boolean(this.current)
  }

  get home() {
    return this.current?.homeAtStart ?? this.config.taHome
  }

  get captureActive() {
    return Boolean(this.current?.capture)
  }

  get engine() {
    return this.current?.engine
  }

  /** 当前维护运行结束的 promise；转生/删旧家前用。 */
  whenIdle() {
    return this.current?.whenIdle() ?? Promise.resolve(null)
  }

  runMaintenanceNow(options) {
    return this.current?.runMaintenanceNow(options) ?? { started: false, reason: 'disabled' }
  }

  maintenanceStatus() {
    return this.current?.maintenanceStatus() ?? null
  }

  start() {
    if (this.current && !this.current.disposed) return this.current
    this.current = new RuntimeHandle({ ctx: this.ctx, config: this.config, logger: this.logger })
    return this.current
  }

  stop() {
    const current = this.current
    this.current = undefined
    try {
      current?.dispose()
    } catch (cause) {
      this.logger?.warn?.(`[dsh-ta] runtime stop failed: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }

  rebind() {
    this.stop()
    return this.start()
  }

  handle(session, event) {
    this.current?.handle(session, event)
  }

  handleDispose(session) {
    this.handle(session, { type: 'session/disposed' })
  }

  dispose() {
    this.stop()
  }
}
