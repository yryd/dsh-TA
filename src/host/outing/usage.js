/**
 * 没有预算 monitor 的出门（普通聊天 / 22:45 辖区）也要记录实际花费。
 *
 * RuntimeHandle 把每个 session/event 转进来：
 * - assistant/message：如果 active 属于该 session，累计本次花费写入 active；
 * - turn/end：该 turn 已经进 usage 账本，把 active 的实时花费归零，避免 pre-flight 重复计。
 *
 * 自动/「现在出门」的内部会话已有 OutingBudgetMonitor，这里跳过，避免重复累加。
 */

import { calculateCost, loadPricing } from '../usage/pricing.js'
import { readInternalSessions } from '../storage/index.js'
import { activeForSession, markActiveSpent, resetActiveSpent } from './state.js'

function internalPurpose(config, sessionId) {
  try {
    const value = readInternalSessions(config)
    return Array.isArray(value) ? '' : (value?.[sessionId] ?? '')
  } catch {
    return ''
  }
}

export function createOutingUsageTracker(config, { usageLedger = null } = {}) {
  const pricing = loadPricing(config)
  const turns = new Map()
  return {
    handle(session, event) {
      try {
        const sessionId = String(session?.id ?? '')
        if (!sessionId || !event?.type) return
        if (event.type === 'turn/end') {
          const turn = event.data?.turn
          // 账本 handler 先处理同一事件；只有它确认写入成功，才允许清零实时花费。
          const pending = usageLedger?.isPending?.(sessionId, turn) === true
          turns.delete(sessionId)
          if (!pending) resetActiveSpent(config, sessionId)
          return
        }
        if (event.type !== 'assistant/message') return
        const active = activeForSession(config, sessionId)
        if (!active) return
        // 内部自由出门已有实时 monitor；辖区没有 monitor，继续在这里记。
        if (internalPurpose(config, sessionId) === 'outing' && active.source !== 'jurisdiction') return
        const data = event.data ?? {}
        const usage = data.usage ?? data.message?.usage
        if (!usage) return
        const step = {
          uncachedInput: Number(usage.inputTokens) || 0,
          cacheRead: Number(usage.cacheReadTokens) || 0,
          cacheWrite: Number(usage.cacheWriteTokens) || 0,
          output: Number(usage.outputTokens) || 0,
        }
        const model = data.message?.source?.model ?? data.source?.model ?? data.model ?? 'unknown'
        const cost = calculateCost(step, model, pricing)
        if (!Number.isFinite(cost)) return
        const next = (turns.get(sessionId) ?? 0) + cost
        turns.set(sessionId, next)
        markActiveSpent(config, active.id, next)
      } catch {
        /* 用量统计不能影响会话 */
      }
    },
    dispose() {
      turns.clear()
    },
  }
}
