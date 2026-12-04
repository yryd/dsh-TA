import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../config.js'
import {
  acquireMaintenanceLock, maintenanceLockPath, readMaintenanceLock, releaseMaintenanceLock,
} from '../maintenance/lock.js'
import { appendRun, latestRun, readRuns, recentSourceBundles, RUNS_LIMIT } from '../maintenance/runs.js'
import {
  consumedTargets, emptyConsumption, isConsumedFor, markConsumed, pruneConsumption,
  readConsumption, writeConsumption,
} from '../maintenance/consumption.js'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-lock-'))
  mkdirSync(join(home, 'state'), { recursive: true })
  return { home, config: normalizeConfig({ taHome: home }) }
}

test('维护锁原子互斥：同一时刻只有一个成功', () => {
  const { config } = fixture()
  const first = acquireMaintenanceLock(config, { runId: 'run-a', runDate: '2026-12-04' })
  assert.equal(first.acquired, true)
  assert.equal(readMaintenanceLock(config).runId, 'run-a')
  const second = acquireMaintenanceLock(config, { runId: 'run-b', runDate: '2026-12-04' })
  assert.equal(second.acquired, false)
  assert.equal(second.reason, 'held')
})

test('只释放自己的锁', () => {
  const { config } = fixture()
  acquireMaintenanceLock(config, { runId: 'run-a', runDate: '2026-12-04' })
  assert.equal(releaseMaintenanceLock(config, 'run-b'), false)
  assert.equal(readMaintenanceLock(config).runId, 'run-a')
  assert.equal(releaseMaintenanceLock(config, 'run-a'), true)
  assert.equal(readMaintenanceLock(config), null)
})

test('pid 不存在的陈旧锁可以接手', () => {
  const { config } = fixture()
  writeFileSync(maintenanceLockPath(config), JSON.stringify({
    pid: 999_999,
    runId: 'run-dead',
    runDate: '2026-12-04',
    startedAt: new Date().toISOString(),
  }))
  const result = acquireMaintenanceLock(config, { runId: 'run-new', runDate: '2026-12-04' })
  assert.equal(result.acquired, true)
  assert.equal(result.staleRemoved, true)
  assert.equal(readMaintenanceLock(config).runId, 'run-new')
})

test('超过 2 小时的锁视为陈旧', () => {
  const { config } = fixture()
  writeFileSync(maintenanceLockPath(config), JSON.stringify({
    pid: process.ppid,
    runId: 'run-old',
    runDate: '2026-12-03',
    startedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
  }))
  const result = acquireMaintenanceLock(config, { runId: 'run-new', runDate: '2026-12-04' })
  assert.equal(result.acquired, true)
  assert.equal(result.stale, 'too-old')
})

test('损坏的锁按陈旧处理', () => {
  const { config } = fixture()
  writeFileSync(maintenanceLockPath(config), 'not-json')
  const result = acquireMaintenanceLock(config, { runId: 'run-new', runDate: '2026-12-04' })
  assert.equal(result.acquired, true)
  assert.equal(result.staleRemoved, true)
})

test('runs.jsonl 追加并按 400 行截断', () => {
  const { config, home } = fixture()
  for (let index = 0; index < RUNS_LIMIT + 5; index += 1) {
    appendRun(config, { runId: `run-${index}`, runDate: '2026-12-04', status: 'ok' })
  }
  const runs = readRuns(config)
  assert.equal(runs.length, RUNS_LIMIT)
  assert.equal(runs[0].runId, 'run-5')
  assert.equal(latestRun(config).runId, `run-${RUNS_LIMIT + 4}`)
  const text = readFileSync(join(home, 'state/runs.jsonl'), 'utf8')
  assert.equal(text.trim().split('\n').length, RUNS_LIMIT)
})

test('runs.jsonl 损坏行被跳过', () => {
  const { config, home } = fixture()
  writeFileSync(join(home, 'state/runs.jsonl'), '{"runId":"a"}\n{bad\n{"runId":"b"}\n')
  assert.deepEqual(readRuns(config).map(run => run.runId), ['a', 'b'])
})

test('周更按 sourceId 归并最近 7 天的 artifacts', () => {
  const { config } = fixture()
  const now = Date.now()
  appendRun(config, {
    runId: 'run-1',
    finishedAt: new Date(now - 2 * 86_400_000).toISOString(),
    stages: [
      { stage: 'diary', status: 'ok', artifact: 'diary/2026-12-02.md', sourceIds: ['chat:s1:2026-12-02', 'outing:x'] },
      { stage: 'recent', status: 'ok', artifact: 'RECENT-MEMORY.md', sourceIds: ['chat:s1:2026-12-02'] },
      { stage: 'self', status: 'failed', artifact: 'self/ME.md', sourceIds: ['chat:s1:2026-12-02'] },
    ],
  })
  appendRun(config, {
    runId: 'run-old',
    finishedAt: new Date(now - 30 * 86_400_000).toISOString(),
    stages: [{ stage: 'diary', status: 'ok', artifact: 'diary/old.md', sourceIds: ['chat:old:2026-11-01'] }],
  })
  const bundles = recentSourceBundles(config, { nowMs: now })
  assert.deepEqual(bundles.map(item => item.sourceId).sort(), ['chat:s1:2026-12-02', 'outing:x'])
  assert.deepEqual(bundles.find(item => item.sourceId === 'chat:s1:2026-12-02').artifacts.sort(), ['RECENT-MEMORY.md', 'diary/2026-12-02.md'])
})

test('消费账本按 (素材, 目标文件) 记账', () => {
  const ledger = emptyConsumption()
  markConsumed(ledger, 'chat:s1:2026-12-04', 'diary/2026-12-04.md', { runId: 'run-1' })
  assert.deepEqual(consumedTargets(ledger, 'chat:s1:2026-12-04'), ['diary/2026-12-04.md'])
  assert.equal(isConsumedFor(ledger, 'chat:s1:2026-12-04', 'RECENT-MEMORY.md'), false)
  markConsumed(ledger, 'chat:s1:2026-12-04', 'RECENT-MEMORY.md', { runId: 'run-1' })
  assert.equal(isConsumedFor(ledger, 'chat:s1:2026-12-04', 'RECENT-MEMORY.md'), true)
  assert.equal(ledger.materials['chat:s1:2026-12-04'].firstRun, 'run-1')
})

test('消费账本读写与 180 天清理', () => {
  const { config, home } = fixture()
  const ledger = emptyConsumption()
  markConsumed(ledger, 'old', 'diary/old.md', { at: new Date(Date.now() - 200 * 86_400_000).toISOString() })
  markConsumed(ledger, 'new', 'diary/new.md', { runId: 'run-2' })
  writeConsumption(config, ledger)
  const loaded = readConsumption(config)
  assert.equal(loaded.materials.new.artifacts['diary/new.md'].runId, 'run-2')
  assert.deepEqual(pruneConsumption(loaded), ['old'])
  const onDisk = JSON.parse(readFileSync(join(home, 'state/material-consumption.json'), 'utf8'))
  assert.ok(onDisk.materials.new)
  writeFileSync(join(home, 'state/material-consumption.json'), '{bad')
  assert.deepEqual(readConsumption(config), emptyConsumption())
})
