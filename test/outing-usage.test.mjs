import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { createOutingUsageTracker } from '../src/host/outing/usage.js'
import {
  readOutingActive, startOuting,
} from '../src/host/outing/index.js'

function configFor(dir) {
  return normalizeConfig({ taHome: dir, timezone: 'Asia/Shanghai' })
}

function usageEvent(turn = 1) {
  return {
    type: 'assistant/message',
    data: {
      turn,
      usage: { inputTokens: 20000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
      message: { source: { model: 'deepseek-flash' } },
    },
  }
}

test('普通聊天出门：tracker 记录实际花费，turn/end 不重复', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-usage-tracker-'))
  const config = configFor(dir)
  startOuting(config, { keyword: '聊天出门', mode: 'explore', source: 'given' }, { sessionId: 'chat-1' })
  const tracker = createOutingUsageTracker(config)
  tracker.handle({ id: 'chat-1' }, usageEvent())
  const active = readOutingActive(config)
  assert.ok(active.totalCostCny > 0)
  assert.ok(active.spentCny > 0)
  tracker.handle({ id: 'chat-1' }, { type: 'turn/end', data: { turn: 1 } })
  const after = readOutingActive(config)
  assert.equal(after.spentCny, 0)
  assert.equal(after.totalCostCny, active.totalCostCny)
})

test('辖区出门：内部会话没有 monitor 时 tracker 仍然记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-usage-jurisdiction-'))
  const config = configFor(dir)
  mkdirSync(join(dir, 'state'), { recursive: true })
  writeFileSync(join(dir, 'state/internal-sessions.json'), JSON.stringify({ 'j-1': 'outing' }) + '\n')
  startOuting(config, {
    keyword: '辖区', mode: 'explore', source: 'jurisdiction',
  }, { sessionId: 'j-1' })
  const tracker = createOutingUsageTracker(config)
  tracker.handle({ id: 'j-1' }, usageEvent())
  assert.ok(readOutingActive(config).totalCostCny > 0)
})

test('自动/现在出门的内部 monitor 会话不再被 tracker 重复累加', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-usage-auto-'))
  const config = configFor(dir)
  mkdirSync(join(dir, 'state'), { recursive: true })
  writeFileSync(join(dir, 'state/internal-sessions.json'), JSON.stringify({ 'auto-1': 'outing' }) + '\n')
  startOuting(config, {
    keyword: '自动出门', mode: 'explore', source: 'given',
  }, { sessionId: 'auto-1' })
  const tracker = createOutingUsageTracker(config)
  tracker.handle({ id: 'auto-1' }, usageEvent())
  assert.equal(readOutingActive(config).totalCostCny, 0)
})

test('账本尚有 pending 时不清零 active 实时花费', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-usage-pending-'))
  const config = configFor(dir)
  startOuting(config, { keyword: '聊天出门', mode: 'explore', source: 'given' }, { sessionId: 'chat-pending' })
  const tracker = createOutingUsageTracker(config, { usageLedger: { isPending: () => true } })
  tracker.handle({ id: 'chat-pending' }, usageEvent())
  const active = readOutingActive(config)
  assert.ok(active.spentCny > 0)
  tracker.handle({ id: 'chat-pending' }, { type: 'turn/end', data: { turn: 1 } })
  assert.equal(readOutingActive(config).spentCny, active.spentCny)
})
