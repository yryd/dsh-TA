/**
 * 监听薄触发会话：完成记录 + durable turn/end(completed) + 短静默窗口，
 * 三者都满足才删除会话；异常结束或没有成功记录时保留现场。
 */
import { isMaintenanceSession } from '../gates.js'
import { latestCompletion } from './completions.js'
import {
  cleanupSession, processCleanupQueue, recoverMaintenanceSessions,
} from './session-cleanup.js'

function quietMs() {
  return Number(process.env.DSH_TA_CLEANUP_QUIET_MS ?? 2000)
}
const RECOVER_DELAY_MS = 1500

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
    } catch (error) {
      this.logger?.warn?.(`[dsh-ta] 维护会话恢复清理失败：${error instanceof Error ? error.message : String(error)}`)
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
    try {
      if (!isMaintenanceSession(this.ctx, session, this.config)) return
    } catch {
      return
    }
    if (latestCompletion(this.config, id)?.success !== true) return
    this.schedule(id)
  }

  schedule(id) {
    this.cancel(id)
    const timer = setTimeout(() => {
      this.timers.delete(id)
      void this.cleanup(id)
    }, quietMs())
    timer.unref?.()
    this.timers.set(id, timer)
  }

  cancel(id) {
    const timer = this.timers.get(id)
    if (!timer) return
    clearTimeout(timer)
    this.timers.delete(id)
  }

  async cleanup(id) {
    if (this.disposed) return
    // 静默窗口结束再确认一次：没有成功记录就不删。
    if (latestCompletion(this.config, id)?.success !== true) return
    try {
      const result = await cleanupSession({
        ctx: this.ctx,
        config: this.config,
        sessionId: id,
        logger: this.logger,
      })
      if (result?.status !== 'deleted') {
        this.logger?.warn?.(`[dsh-ta] 维护会话暂未删除（${result?.status}）：${id} ${result?.reason ?? ''}`)
      }
    } catch (error) {
      this.logger?.warn?.(`[dsh-ta] 维护会话删除失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  dispose() {
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    if (this.recoverTimer) {
      clearTimeout(this.recoverTimer)
      this.recoverTimer = null
    }
  }
}
