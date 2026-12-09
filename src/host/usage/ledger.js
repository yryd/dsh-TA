/** Durable per-turn usage ledger for Ta sessions. */
import { appendFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTaSession } from '../gates.js'
import { readInternalSessions, todayText } from '../storage/index.js'
import { calculateCost, loadPricing } from './pricing.js'

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0
}

function usageFromEvent(event) {
  const data = event?.data ?? {}
  return data.usage ?? data.message?.usage ?? null
}

function modelFromEvent(event) {
  const data = event?.data ?? {}
  return data.message?.source?.model ?? data.source?.model ?? data.model ?? 'unknown'
}

function totalTokens(tokens) {
  return (Number(tokens?.uncachedInput) || 0)
    + (Number(tokens?.cacheRead) || 0)
    + (Number(tokens?.cacheWrite) || 0)
    + (Number(tokens?.output) || 0)
}

/**
 * 追加一条 usage 记录到当天的 JSONL。维护调用与聊天调用共用这个入口：
 * 维护调用带 callId，同一 run 阶段多次调用不会被聚合去重误合并。
 *
 * record: { sessionId, turn, callId?, category, model, tokens, ts?, dateText?, costCny? }
 */
export function appendUsageRecord(config, record) {
  if (!record || typeof record !== 'object') return null
  const tokens = record.tokens ?? {}
  if (totalTokens(tokens) <= 0) return null
  const date = typeof record.dateText === 'string' && record.dateText ? record.dateText : todayText(config)
  const pricing = loadPricing(config)
  const costCny = record.costCny === undefined
    ? calculateCost(tokens, record.model, pricing)
    : record.costCny
  const entry = {
    ts: typeof record.ts === 'string' && record.ts ? record.ts : new Date().toISOString(),
    sessionId: String(record.sessionId ?? 'unknown'),
    turn: String(record.turn ?? 'unknown'),
    ...(typeof record.callId === 'string' && record.callId ? { callId: record.callId } : {}),
    category: String(record.category ?? 'chat'),
    model: record.model || 'unknown',
    tokens: {
      uncachedInput: Number(tokens.uncachedInput) || 0,
      cacheRead: Number(tokens.cacheRead) || 0,
      cacheWrite: Number(tokens.cacheWrite) || 0,
      output: Number(tokens.output) || 0,
    },
    currency: pricing.currency ?? 'CNY',
    priceVersion: pricing.version,
    costCny,
  }
  const directory = resolve(config.taHome, 'state/usage')
  mkdirSync(directory, { recursive: true })
  appendFileSync(resolve(directory, `${date}.jsonl`), JSON.stringify(entry) + '\n')
  return entry
}

export class UsageLedger {
  constructor({ ctx, config, logger = null, onPersisted = null }) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.onPersisted = onPersisted
    this.turns = new Map()
    this.pending = new Map()
    this.outingTurns = new Set()
    this.started = false
  }

  start() {
    if (this.started) return
    this.started = true
  }

  handle(session, event) {
    if (!session || !event) return
    try {
      // 上一次 turn/end 写失败时，在下一个事件到来前先重试。
      this.flush()
      if (!isTaSession(this.ctx, session, this.config)) return
      if (event.type === 'tool/call') {
        const name = event.data?.name
        const turn = event.data?.turn
        if (typeof name === 'string' && name.startsWith('ta_outing_') && turn !== undefined) {
          const key = `${session.id}:${turn}`
          this.outingTurns.add(key)
          const current = this.turns.get(key)
          if (current) current.category = 'outing'
        }
        return
      }
      if (event.type === 'assistant/message') {
        const usage = usageFromEvent(event)
        if (!usage) return
        const turn = event.data?.turn ?? event.data?.message?.turn ?? 'unknown'
        const key = `${session.id}:${turn}`
        const current = this.turns.get(key) ?? {
          sessionId: String(session.id),
          turn,
          tokens: { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
          model: modelFromEvent(event),
          category: this.outingTurns.has(key) ? 'outing' : this.category(session),
          firstAt: event.time ?? Date.now(),
        }
        current.tokens.uncachedInput += number(usage.inputTokens)
        current.tokens.cacheRead += number(usage.cacheReadTokens)
        current.tokens.cacheWrite += number(usage.cacheWriteTokens)
        current.tokens.output += number(usage.outputTokens)
        current.model = modelFromEvent(event)
        this.turns.set(key, current)
        return
      }
      if (event.type !== 'turn/end') return
      const turn = event.data?.turn ?? 'unknown'
      const key = `${session.id}:${turn}`
      const current = this.turns.get(key)
      if (!current) return
      this.turns.delete(key)
      this.outingTurns.delete(key)
      // 成功追加后才移除 pending；失败时保留，等待下一个事件重试。
      this.pending.set(key, current)
      this.flush()
    } catch {
      /* usage accounting must never stop a turn */
    }
  }

  /** 供出门 tracker 判断本 turn 是否已可靠写入账本，再决定是否清零实时花费。 */
  isPending(sessionId, turn) {
    return this.pending.has(`${String(sessionId)}:${turn ?? 'unknown'}`)
  }

  pendingCount() {
    return this.pending.size
  }

  flush() {
    for (const [key, item] of this.pending) {
      try {
        const entry = this.append(item)
        this.pending.delete(key)
        try {
          this.onPersisted?.(entry ?? item)
        } catch {
          /* 确认回调不能反过来阻塞账本 */
        }
      } catch (error) {
        this.logger?.warn?.(`[dsh-ta] usage 写入失败，保留 pending：${error?.message ?? error}`)
      }
    }
  }

  category(session) {
    let preset
    try {
      preset = this.ctx.agentPresets?.presetForSession?.(session)
    } catch {
      preset = undefined
    }
    const id = String(session.id ?? '')
    if (id.startsWith('dsh-im-session-')) return 'chat'
    const internal = readInternalSessions(this.config)
    const purpose = internal?.[id]
    if (purpose === 'heartbeat') return purpose
    if (purpose === 'outing' || purpose === 'jurisdiction') return 'outing'
    return 'chat'
  }

  append(item) {
    return appendUsageRecord(this.config, item)
  }
}

export function readUsageRecords(config, date) {
  const path = resolve(config.taHome, 'state/usage', `${date}.jsonl`)
  try {
    const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean)
    return lines.flatMap(line => {
      try {
        const value = JSON.parse(line)
        return value && typeof value === 'object' ? [value] : []
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
}


/**
 * 清零本地花销账本：只删除 state/usage 下的日期 JSONL，不碰目录和其他文件。
 * 返回删除的文件数、记录数和警告；TA 家未配置时什么都不做。
 */
export function resetUsage(config) {
  const home = config?.taHome
  if (typeof home !== 'string' || home.length === 0) {
    return { files: 0, records: 0, warnings: ['TA 的家尚未配置'] }
  }
  const directory = resolve(home, 'state/usage')
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return { files: 0, records: 0, warnings: [] }
  }
  let files = 0
  let records = 0
  const warnings = []
  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(entry.name)) continue
    const path = resolve(directory, entry.name)
    try {
      records += readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).length
      unlinkSync(path)
      files += 1
    } catch (cause) {
      warnings.push(`删除 ${entry.name} 失败：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  return { files, records, warnings }
}
