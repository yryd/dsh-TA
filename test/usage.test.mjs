import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UsageLedger, resetUsage } from '../src/host/usage/ledger.js'
import { aggregateUsage, usageCsv } from '../src/host/usage/aggregate.js'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-usage-'))
  const ctx = { agentPresets: { presetForSession: () => 'ta' } }
  const config = { taHome: dir, timezone: 'Asia/Shanghai', presets: ['ta'] }
  const session = { id: 'session-usage', header: { cwd: dir } }
  return { dir, ctx, config, session }
}

test('usage ledger records per-turn tokens and price', () => {
  const { dir, ctx, config, session } = fixture()
  const ledger = new UsageLedger({ ctx, config })
  ledger.handle(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      usage: { inputTokens: 1000, cacheReadTokens: 200, cacheWriteTokens: 100, outputTokens: 300 },
      message: { source: { model: 'deepseek-flash' } },
    },
  })
  ledger.handle(session, { type: 'turn/end', data: { turn: 1 } })
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const file = join(dir, 'state/usage', `${date}.jsonl`)
  const record = JSON.parse(readFileSync(file, 'utf8').trim())
  assert.deepEqual(record.tokens, { uncachedInput: 1000, cacheRead: 200, cacheWrite: 100, output: 300 })
  assert.equal(record.model, 'deepseek-flash')
  assert.ok(record.costCny > 0)
  const report = aggregateUsage(config)
  assert.equal(report.total.turns, 1)
  assert.match(usageCsv(report), /deepseek-flash/)
})

test('usage aggregation deduplicates a session turn', async () => {
  const { ctx, config, session } = fixture()
  const ledger = new UsageLedger({ ctx, config })
  const event = {
    type: 'assistant/message',
    data: { turn: 2, usage: { inputTokens: 10, outputTokens: 5 }, message: { source: { model: 'deepseek-flash' } } },
  }
  ledger.handle(session, event)
  ledger.handle(session, { type: 'turn/end', data: { turn: 2 } })
  const report = aggregateUsage(config)
  assert.equal(report.total.turns, 1)
  assert.equal(report.total.tokens.uncachedInput, 10)
})

test('普通会话里调用 ta_outing_* 的 turn 记为 outing', () => {
  const { dir, ctx, config, session } = fixture()
  const ledger = new UsageLedger({ ctx, config })
  ledger.handle(session, {
    type: 'assistant/message',
    data: { turn: 3, usage: { inputTokens: 10, outputTokens: 5 }, message: { source: { model: 'deepseek-flash' } } },
  })
  ledger.handle(session, {
    type: 'tool/call',
    data: { turn: 3, step: 1, callId: 'c1', name: 'ta_outing_search', arguments: '{}' },
  })
  ledger.handle(session, { type: 'turn/end', data: { turn: 3 } })
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const record = JSON.parse(readFileSync(join(dir, 'state/usage', `${date}.jsonl`), 'utf8').trim())
  assert.equal(record.category, 'outing')
})


test('usage aggregation leaves an unpriced total unknown', () => {
  const { dir, config } = fixture()
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const usageDir = join(dir, 'state/usage')
  mkdirSync(usageDir, { recursive: true })
  writeFileSync(join(usageDir, `${date}.jsonl`), JSON.stringify({
    ts: new Date().toISOString(),
    sessionId: 's', turn: 1, category: 'chat', model: 'unknown-model',
    tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 },
    costCny: null,
  }) + '\n')
  const report = aggregateUsage(config)
  assert.equal(report.total.costCny, null)
  assert.equal(report.total.unpricedTurns, 1)
  assert.equal(report.total.pricedTurns, 0)
})

test('resetUsage 只删除日期 JSONL 并返回记录数', () => {
  const { dir, config } = fixture()
  const usageDir = join(dir, 'state/usage')
  mkdirSync(usageDir, { recursive: true })
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  writeFileSync(join(usageDir, `${date}.jsonl`), '{"sessionId":"a","turn":1}\n{"sessionId":"a","turn":2}\n')
  writeFileSync(join(usageDir, 'notes.txt'), 'keep me')

  const result = resetUsage(config)
  assert.equal(result.files, 1)
  assert.equal(result.records, 2)
  assert.deepEqual(result.warnings, [])
  assert.equal(existsSync(join(usageDir, `${date}.jsonl`)), false)
  assert.equal(readFileSync(join(usageDir, 'notes.txt'), 'utf8'), 'keep me')
  assert.equal(aggregateUsage(config).total.turns, 0)
})

test('resetUsage 未配置家时不做任何事', () => {
  const result = resetUsage({ taHome: '' })
  assert.equal(result.files, 0)
  assert.equal(result.records, 0)
  assert.ok(result.warnings.length > 0)
})

test('维护调用的 callId 不会被 turn 去重合并', () => {
  const { dir, config } = fixture()
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const usageDir = join(dir, 'state/usage')
  mkdirSync(usageDir, { recursive: true })
  const base = { ts: new Date().toISOString(), sessionId: 'maintenance', turn: 'run-1', category: 'maintenance', model: 'deepseek-flash' }
  writeFileSync(join(usageDir, `${date}.jsonl`), [
    JSON.stringify({ ...base, callId: 'run-1:recent:judgment:1', tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 } }),
    JSON.stringify({ ...base, callId: 'run-1:recent:writing:1', tokens: { uncachedInput: 20, cacheRead: 0, cacheWrite: 0, output: 8 } }),
    JSON.stringify({ ...base, tokens: { uncachedInput: 100, cacheRead: 0, cacheWrite: 0, output: 50 } }),
  ].join('\n') + '\n')
  const report = aggregateUsage(config)
  assert.equal(report.total.turns, 3)
  assert.equal(report.total.tokens.uncachedInput, 130)
  assert.equal(report.byCategory.maintenance.turns, 3)
})

test('usage 写入失败保留 pending，下一个事件重试并确认', () => {
  const { ctx, config, session } = fixture()
  const ledger = new UsageLedger({ ctx, config })
  let attempts = 0
  let persisted = 0
  ledger.append = item => {
    attempts += 1
    if (attempts === 1) throw new Error('temporary write failure')
    return { ...item, persisted: true }
  }
  ledger.onPersisted = () => { persisted += 1 }
  ledger.handle(session, {
    type: 'assistant/message',
    data: {
      turn: 7,
      usage: { inputTokens: 10, outputTokens: 5 },
      message: { source: { model: 'deepseek-flash' } },
    },
  })
  ledger.handle(session, { type: 'turn/end', data: { turn: 7 } })
  assert.equal(ledger.pendingCount(), 1)
  assert.equal(ledger.isPending(session.id, 7), true)
  assert.equal(persisted, 0)

  ledger.handle(session, {
    type: 'assistant/message',
    data: {
      turn: 8,
      usage: { inputTokens: 1, outputTokens: 1 },
      message: { source: { model: 'deepseek-flash' } },
    },
  })
  assert.equal(ledger.pendingCount(), 0)
  assert.equal(attempts, 2)
  assert.equal(persisted, 1)
  assert.equal(ledger.isPending(session.id, 7), false)
})
