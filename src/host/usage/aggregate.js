/** Read-only aggregation over the local usage ledger. */
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { readUsageRecords } from './ledger.js'
import { loadPricing } from './pricing.js'

function empty() {
  return {
    tokens: { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    costCny: null,
    turns: 0,
    pricedTurns: 0,
    unpricedTurns: 0,
  }
}

function add(target, record) {
  target.turns += 1
  for (const key of Object.keys(target.tokens)) target.tokens[key] += Number(record.tokens?.[key]) || 0
  if (Number.isFinite(record.costCny)) {
    target.pricedTurns += 1
    target.costCny = (target.costCny ?? 0) + record.costCny
  } else {
    target.unpricedTurns += 1
  }
}

export function aggregateUsage(config, { from, to } = {}) {
  const directory = resolve(config.taHome, 'state/usage')
  let files = []
  try {
    files = readdirSync(directory).filter(name => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name)).sort()
  } catch {
    return { currency: loadPricing(config).currency ?? 'CNY', total: empty(), byDay: {}, byModel: {}, byCategory: {}, records: [] }
  }
  const records = []
  const seen = new Set()
  for (const file of files) {
    const date = file.slice(0, 10)
    if (from && date < from) continue
    if (to && date > to) continue
    for (const record of readUsageRecords(config, date)) {
      if (!record || typeof record !== 'object' || typeof record.sessionId !== 'string') continue
      // 维护调用同一 run 里会发多次模型请求，用 callId 区分；旧记录退回按会话+turn 去重。
      const key = typeof record.callId === 'string' && record.callId
        ? `${record.sessionId}:${record.turn}:${record.callId}`
        : `${record.sessionId}:${record.turn}`
      if (seen.has(key)) continue
      seen.add(key)
      records.push(record)
    }
  }
  const total = empty()
  const byDay = {}
  const byModel = {}
  const byCategory = {}
  for (const record of records) {
    add(total, record)
    const day = String(record.ts).slice(0, 10)
    for (const [bucket, key] of [[byDay, day], [byModel, record.model], [byCategory, record.category]]) {
      bucket[key] ??= empty()
      add(bucket[key], record)
    }
  }
  const pricing = loadPricing(config)
  const currency = records.find(record => typeof record.currency === 'string')?.currency ?? pricing.currency ?? 'CNY'
  total.currency = currency
  return { currency, total, byDay, byModel, byCategory, records }
}

export function usageCsv(aggregate) {
  const rows = [['date', 'category', 'model', 'uncached_input', 'cache_read', 'cache_write', 'output', 'cost_cny']]
  for (const record of aggregate.records) {
    rows.push([
      String(record.ts).slice(0, 10), record.category, record.model,
      record.tokens.uncachedInput, record.tokens.cacheRead, record.tokens.cacheWrite,
      record.tokens.output, record.costCny ?? '',
    ])
  }
  return rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\n') + '\n'
}
