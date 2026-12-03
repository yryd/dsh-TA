import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UsageLedger } from '../usage/ledger.js'
import { aggregateUsage, usageCsv } from '../usage/aggregate.js'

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
