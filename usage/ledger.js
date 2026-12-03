/** Durable per-turn usage ledger for Ta sessions. */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTaSession } from '../gates.js'
import { readInternalSessions, todayText } from '../storage.js'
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

export class UsageLedger {
  constructor({ ctx, config }) {
    this.ctx = ctx
    this.config = config
    this.turns = new Map()
    this.started = false
  }

  start() {
    if (this.started) return
    this.started = true
  }

  handle(session, event) {
    if (!session || !event) return
    try {
      if (!isTaSession(this.ctx, session, this.config)) return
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
          category: this.category(session),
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
      this.append(current)
    } catch {
      /* usage accounting must never stop a turn */
    }
  }

  category(session) {
    let preset
    try {
      preset = this.ctx.agentPresets?.presetForSession?.(session)
    } catch {
      preset = undefined
    }
    if (preset === 'ta-review') return 'review'
    const id = String(session.id ?? '')
    if (id.startsWith('dsh-im-session-')) return 'chat'
    const internal = readInternalSessions(this.config)
    const purpose = internal?.[id]
    if (purpose === 'heartbeat' || purpose === 'outing') return purpose
    return 'chat'
  }

  append(item) {
    const total = item.tokens.uncachedInput + item.tokens.cacheRead + item.tokens.cacheWrite + item.tokens.output
    if (total <= 0) return
    const date = todayText(this.config)
    const pricing = loadPricing(this.config)
    const costCny = calculateCost(item.tokens, item.model, pricing)
    const record = {
      ts: new Date().toISOString(),
      sessionId: item.sessionId,
      turn: item.turn,
      category: item.category,
      model: item.model || 'unknown',
      tokens: item.tokens,
      currency: pricing.currency ?? 'CNY',
      priceVersion: pricing.version,
      costCny,
    }
    const directory = resolve(this.config.taHome, 'state/usage')
    mkdirSync(directory, { recursive: true })
    appendFileSync(resolve(directory, `${date}.jsonl`), JSON.stringify(record) + '\n')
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
