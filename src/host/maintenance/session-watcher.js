/**
 * 监听薄触发会话：完成记录 + durable turn/end(completed) + 短静默窗口，
 * 三者都满足才删除会话；异常结束或没有成功记录时保留现场。
 */
import { isMaintenanceSession } from '../gates.js'
import { latestCompletion } from './completions.js'
import { readInternalSessions, removeInternalSession } from '../storage/index.js'
import {
  cleanupSession, processCleanupQueue, recoverMaintenanceSessions,
} from './session-cleanup.js'

function quietMs() {
  return Number(process.env.DSH_TA_CLEANUP_QUIET_MS ?? 2000)
}
const RECOVER_DELAY_MS = 1500
const LIFE_PURPOSES = new Set(['heartbeat', 'outing', 'jurisdiction'])

/** internal-sessions.json 里的用途标记：区分心跳/辖区等生活活动会话。 */
function internalPurpose(config, sessionId) {
  const value = readInternalSessions(config)
  if (Array.isArray(value)) return value.map(String).includes(String(sessionId)) ? 'other' : ''
  const purpose = value && typeof value === 'object' ? value[String(sessionId)] : undefined
  return typeof purpose === 'string' ? purpose : ''
}

export class MaintenanceSessionWatcher {
  constructor({ ctx, config, logger }) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.timers = new Map()
    this.recoverTimer = null
    this.disposed = false
  }

  start() {
    this.recoverTimer = setTimeout(() => {
      this.recoverTimer = null
      void this.recover()
    }, RECOVER_DELAY_MS)
    this.recoverTimer.unref?.()
  }

  async recover() {
    if (this.disposed) return
    try {
      await processCleanupQueue({ ctx: this.ctx, config: this.config, logger: this.logger })
      await recoverMaintenanceSessions({ ctx: this.ctx, config: this.config, logger: this.logger })
      await this.recoverLifeSessions()
    } catch (error) {
      this.logger?.warn?.(`[dsh-ta] 维护会话恢复清理失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 启动时清理上一次进程遗留的生活活动会话（心跳/辖区）。
   * 只处理 internal-sessions.json 里标记过的冷会话；live 会话留给 turn/end。
   */
  async recoverLifeSessions() {
    if (this.disposed) return
    const value = readInternalSessions(this.config)
    const entries = Array.isArray(value)
      ? value.map(id => [String(id), 'other'])
      : Object.entries(value && typeof value === 'object' ? value : {})
    if (entries.length === 0) return
    const agents = this.ctx.get?.('agents')
    for (const [id, purpose] of entries) {
      if (!LIFE_PURPOSES.has(String(purpose))) continue
      try {
        // 正在跑的一轮不能删；空闲的 live 会话交给 cleanupSession 安全 detach。
        const agent = typeof agents?.get === 'function' ? agents.get(id) : undefined
        if (agent && agent.status === 'running') continue
        const result = await cleanupSession({
          ctx: this.ctx,
          config: this.config,
          sessionId: id,
          logger: this.logger,
        })
        if (result?.status === 'deleted') {
          removeInternalSession(this.config, id)
        } else if (result?.status !== 'pending') {
          this.logger?.warn?.(`[dsh-ta] 生活会话暂未删除（${result?.status}）：${id} ${result?.reason ?? ''}`)
        }
      } catch (error) {
        this.logger?.warn?.(`[dsh-ta] 生活会话清理失败：${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  handle(session, event) {
    if (this.disposed || !session?.id || !event?.type) return
    const id = String(session.id)
    if (event.type === 'turn/start') {
      this.cancel(id)
      return
    }
    if (event.type !== 'turn/end') return
    if (event.data?.reason?.kind !== 'completed') return
    const purpose = internalPurpose(this.config, id)
    if (LIFE_PURPOSES.has(purpose)) {
      this.schedule(id, true)
      return
    }
    try {
      if (!isMaintenanceSession(this.ctx, session, this.config)) return
    } catch {
      return
    }
    if (latestCompletion(this.config, id)?.success !== true) return
    this.schedule(id, false)
  }

  schedule(id, life = false) {
    this.cancel(id)
    const timer = setTimeout(() => {
      const entry = this.timers.get(id)
      this.timers.delete(id)
      void this.cleanup(id, entry?.life === true || life)
    }, quietMs())
    timer.unref?.()
    this.timers.set(id, { timer, life })
  }

  cancel(id) {
    const entry = this.timers.get(id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.timers.delete(id)
  }

  async cleanup(id, life = false) {
    if (this.disposed) return
    if (life) {
      // 静默窗口结束再确认：标记被移除（例如用户继续会话）就不删。
      if (!LIFE_PURPOSES.has(internalPurpose(this.config, id))) return
    } else if (latestCompletion(this.config, id)?.success !== true) {
      // 静默窗口结束再确认一次：没有成功记录就不删。
      return
    }
    try {
      const result = await cleanupSession({
        ctx: this.ctx,
        config: this.config,
        sessionId: id,
        logger: this.logger,
      })
      if (result?.status === 'deleted' && life) removeInternalSession(this.config, id)
      if (result?.status !== 'deleted') {
        this.logger?.warn?.(`[dsh-ta] 内部会话暂未删除（${result?.status}）：${id} ${result?.reason ?? ''}`)
      }
    } catch (error) {
      this.logger?.warn?.(`[dsh-ta] 维护会话删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  dispose() {
    this.disposed = true
    for (const entry of this.timers.values()) clearTimeout(entry.timer)
    this.timers.clear()
    if (this.recoverTimer) {
      clearTimeout(this.recoverTimer)
      this.recoverTimer = null
    }
  }
}
