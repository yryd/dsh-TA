import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Capture } from './memory/capture.js'
import { Outbox } from './memory/outbox.js'
import { sendAutoMemory } from './reme.js'
import { isTaSession } from './gates.js'
import { internalSessionIds, recordSessionMap } from './storage/index.js'
import {
  startDreamClock, startExplorationClock, startHeartbeat, startJurisdictionOuting, startOutingCleanup,
} from './runtime.js'
import { MaintenanceEngine } from './maintenance/engine.js'
import { ensureMaintenanceSchedule, removeMaintenanceSchedule } from './maintenance/schedule.js'
import { createOutingUsageTracker } from './outing/usage.js'
import { resetActiveSpent } from './outing/index.js'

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
  constructor({ ctx, config, logger, usageLedger = null }) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.usageLedger = usageLedger
    this.homeAtStart = config.taHome
    this.capture = undefined
    this.engine = undefined
    this.outingUsage = undefined
    this.cleanups = []
    this.disposed = false

    if (!homeExists(config)) return
    try {
      this.outingUsage = createOutingUsageTracker(config, { usageLedger: this.usageLedger })
    } catch {
      this.outingUsage = undefined
    }
    if (config.captureEnabled && config.remeEndpoint) try {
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
    for (const start of [startDreamClock, startHeartbeat, startOutingCleanup, startJurisdictionOuting, startExplorationClock]) {
      try {
        const cleanup = start(ctx, config)
        if (typeof cleanup === 'function') this.cleanups.push(cleanup)
      } catch (cause) {
        this.logger?.warn?.(`[dsh-ta] timer unavailable: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
    }
    // 维护引擎与 Capture/心跳共用同一次 runtime 生命周期：换家前先停它并等待 idle。
    // 引擎始终创建：官方 schedule 负责触发时只停插件内定时器，工具仍可调用引擎。
    this.scheduleActive = false
    this.schedulePending = false
    try {
      this.engine = new MaintenanceEngine({ ctx, config, logger: this.logger })
      this.attachSchedule()
    } catch (cause) {
      this.logger?.warn?.(`[dsh-ta] 维护引擎不可用：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }


  /** 有官方 schedule 就让 schedule 触发；没有就退回插件内定时器。 */
  attachSchedule() {
    if (this.disposed || this.scheduleActive || this.schedulePending) return
    // 家还不存在（全新安装、家已删除）时不要建维护任务，否则会在缺失的 cwd 上
    // 每天新建一个无法完成维护的会话。
    if (!this.engine || !homeExists(this.config)) return
    const schedule = this.ctx.get?.('schedule')
    if (!schedule?.catalog) {
      try { this.engine?.start() } catch { /* engine start is best effort */ }
      return
    }
    this.schedulePending = true
    void ensureMaintenanceSchedule(this.ctx, this.config)
      .then(result => {
        if (this.disposed) {
          // ensure 可能晚于 dispose 完成；把刚建出来的任务再清掉，避免留下无工具可用
          // 的“TA 维护”任务。
          try { void removeMaintenanceSchedule(this.ctx) } catch { /* best effort */ }
          return
        }
        if (result?.active) {
          this.scheduleActive = true
          this.engine?.stopTimer()
        } else {
          this.scheduleActive = false
          this.engine?.start()
        }
      })
      .catch(cause => {
        if (this.disposed) return
        this.scheduleActive = false
        this.logger?.warn?.(`[dsh-ta] schedule 维护任务不可用，退回插件内定时器：${cause instanceof Error ? cause.message : String(cause)}`)
        try { this.engine?.start() } catch { /* best effort */ }
      })
      .finally(() => { this.schedulePending = false })
  }

  handle(session, event) {
    if (this.disposed) return
    try {
      this.outingUsage?.handle(session, event)
    } catch {
      /* 用量统计不能影响会话 */
    }
    try {
      this.capture?.handle(session, event)
    } catch {
      /* adapter diagnostics must not stop sessions */
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    // 插件卸载/换家时移除官方任务，避免留下没有工具可用的空会话任务。
    try { void removeMaintenanceSchedule(this.ctx) } catch { /* best effort */ }
    try {
      this.capture?.dispose()
    } catch {
      /* capture cleanup is best effort */
    }
    this.capture = undefined
    try {
      this.outingUsage?.dispose?.()
    } catch {
      /* best effort */
    }
    this.outingUsage = undefined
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
    const status = this.engine?.status()
    return status ? { ...status, scheduleMode: this.scheduleActive ? 'official' : 'timer' } : null
  }
}

export class RuntimeManager {
  constructor({ ctx, config, logger, usageLedger = null }) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.usageLedger = usageLedger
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

  attachSchedule() {
    this.current?.attachSchedule?.()
  }

  start() {
    if (this.current && !this.current.disposed) return this.current
    this.current = new RuntimeHandle({
      ctx: this.ctx,
      config: this.config,
      logger: this.logger,
      usageLedger: this.usageLedger,
    })
    return this.current
  }

  /** 只有 usage 账本确认写入成功后才清零 active 的实时花费。 */
  handleUsagePersisted(item) {
    if (!item || item.category !== 'outing') return
    try {
      resetActiveSpent(this.config, item.sessionId)
    } catch {
      /* 清零失败不影响账本 */
    }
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


  /** 有官方 schedule 就让 schedule 触发；没有就退回插件内定时器。 */
  attachSchedule() {
    if (this.disposed || this.scheduleActive || this.schedulePending) return
    // 家还不存在（全新安装、家已删除）时不要建维护任务，否则会在缺失的 cwd 上
    // 每天新建一个无法完成维护的会话。
    if (!this.engine || !homeExists(this.config)) return
    const schedule = this.ctx.get?.('schedule')
    if (!schedule?.catalog) {
      try { this.engine?.start() } catch { /* engine start is best effort */ }
      return
    }
    this.schedulePending = true
    void ensureMaintenanceSchedule(this.ctx, this.config)
      .then(result => {
        if (this.disposed) {
          // ensure 可能晚于 dispose 完成；把刚建出来的任务再清掉，避免留下无工具可用
          // 的“TA 维护”任务。
          try { void removeMaintenanceSchedule(this.ctx) } catch { /* best effort */ }
          return
        }
        if (result?.active) {
          this.scheduleActive = true
          this.engine?.stopTimer()
        } else {
          this.scheduleActive = false
          this.engine?.start()
        }
      })
      .catch(cause => {
        if (this.disposed) return
        this.scheduleActive = false
        this.logger?.warn?.(`[dsh-ta] schedule 维护任务不可用，退回插件内定时器：${cause instanceof Error ? cause.message : String(cause)}`)
        try { this.engine?.start() } catch { /* best effort */ }
      })
      .finally(() => { this.schedulePending = false })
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
