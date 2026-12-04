import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../config.js'
import {
  beginRun, emptyMaintenanceState, evaluateMaintenance, finishRun, markWeeklyResult,
  readMaintenanceState, runIdFor, weeklyAnchor, weeklyDue, writeMaintenanceState,
} from '../maintenance/state.js'

const NOW = Date.UTC(2026, 11, 4, 15, 5, 0) // 2026-12-04 23:05 Asia/Shanghai

function fixture(extra = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-state-'))
  const config = normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai', ...extra })
  return { home, config }
}

test('维护状态文件缺失时按默认值处理', () => {
  const { config } = fixture()
  const state = readMaintenanceState(config)
  assert.deepEqual(state, emptyMaintenanceState())
})

test('到点前不触发；到点且当天未成功时触发', () => {
  const { config } = fixture()
  const before = evaluateMaintenance(emptyMaintenanceState(), config, Date.UTC(2026, 11, 4, 14, 0, 0))
  assert.equal(before.due, false)
  assert.equal(before.reason, 'before-time')
  const at = evaluateMaintenance(emptyMaintenanceState(), config, NOW)
  assert.equal(at.due, true)
  assert.equal(at.runDate, '2026-12-04')
})

test('关掉维护开关或正在运行时不触发', () => {
  const disabled = fixture({ maintenanceEnabled: false })
  assert.equal(evaluateMaintenance(emptyMaintenanceState(), disabled.config, NOW).reason, 'disabled')
  const { config } = fixture()
  const running = emptyMaintenanceState()
  running.currentRun = { runId: 'run-x', runDate: '2026-12-04', startedAt: '...' }
  assert.equal(evaluateMaintenance(running, config, NOW).reason, 'run-in-progress')
})

test('当天成功后不再触发；跨天重新触发', () => {
  const { config } = fixture()
  const state = emptyMaintenanceState()
  state.lastSuccessDate = '2026-12-04'
  assert.equal(evaluateMaintenance(state, config, NOW).reason, 'already-succeeded')
  const tomorrow = Date.UTC(2026, 11, 5, 15, 5, 0)
  assert.equal(evaluateMaintenance(state, config, tomorrow).due, true)
  assert.equal(evaluateMaintenance(state, config, tomorrow).runDate, '2026-12-05')
})

test('单日尝试次数用尽后不再自动跑', () => {
  const { config } = fixture()
  const state = emptyMaintenanceState()
  state.attemptDate = '2026-12-04'
  state.attemptsToday = config.maintenanceMaxAttempts
  assert.equal(evaluateMaintenance(state, config, NOW).reason, 'attempts-exhausted')
})

test('失败后按 nextRetryAt 等待，再试一次仍失败则当天停止', () => {
  const { config } = fixture()
  const state = emptyMaintenanceState()
  const runId = runIdFor(config, NOW)
  beginRun(config, state, { runId, runDate: '2026-12-04', nowMs: NOW })
  finishRun(config, state, { runId, runDate: '2026-12-04', status: 'failed', success: false, nowMs: NOW })
  assert.ok(state.nextRetryAt)
  assert.equal(state.consecutiveFailures, 1)
  assert.equal(state.lastSuccessDate, null)
  const retryAt = Date.parse(state.nextRetryAt)
  assert.equal(evaluateMaintenance(state, config, retryAt - 1000).reason, 'retry-wait')
  assert.equal(evaluateMaintenance(state, config, retryAt + 1000).due, true)

  const secondRun = runIdFor(config, retryAt + 1000)
  beginRun(config, state, { runId: secondRun, runDate: '2026-12-04', nowMs: retryAt + 1000 })
  finishRun(config, state, { runId: secondRun, runDate: '2026-12-04', status: 'failed', success: false, nowMs: retryAt + 1000 })
  assert.equal(state.nextRetryAt, null)
  assert.equal(evaluateMaintenance(state, config, retryAt + 60_000).reason, 'attempts-exhausted')
  assert.equal(state.consecutiveFailures, 2)
})

test('成功时写 lastSuccessDate，并清空失败计数', () => {
  const { config } = fixture()
  const state = emptyMaintenanceState()
  state.consecutiveFailures = 2
  const runId = runIdFor(config, NOW)
  beginRun(config, state, { runId, runDate: '2026-12-04', nowMs: NOW })
  const startedAt = state.currentRun.startedAt
  finishRun(config, state, { runId, runDate: '2026-12-04', status: 'ok', success: true, nowMs: NOW + 60_000 })
  assert.equal(state.lastSuccessDate, '2026-12-04')
  assert.equal(state.consecutiveFailures, 0)
  assert.equal(state.nextRetryAt, null)
  assert.equal(state.currentRun, null)
  assert.deepEqual(state.lastRun, {
    runId, runDate: '2026-12-04', status: 'ok', startedAt, finishedAt: state.lastRun.finishedAt,
  })
})

test('跨午夜的运行仍写启动时固定的 runDate', () => {
  const { config } = fixture()
  const state = emptyMaintenanceState()
  const startedAt = Date.UTC(2026, 11, 4, 15, 59, 0) // 23:59
  const runId = runIdFor(config, startedAt)
  beginRun(config, state, { runId, runDate: '2026-12-04', nowMs: startedAt })
  const finishedAt = Date.UTC(2026, 11, 4, 16, 5, 0) // 次日 00:05
  finishRun(config, state, { runId, runDate: '2026-12-04', status: 'ok', success: true, nowMs: finishedAt })
  assert.equal(state.lastSuccessDate, '2026-12-04')
  // 次日 00:05 不在触发时间内，不应马上再跑。
  assert.equal(evaluateMaintenance(state, config, finishedAt).due, false)
})

test('状态文件原子写入并可按 schema 读回', () => {
  const { config, home } = fixture()
  const state = emptyMaintenanceState()
  state.lastSuccessDate = '2026-12-04'
  writeMaintenanceState(config, state)
  const text = readFileSync(join(home, 'state/maintenance-state.json'), 'utf8')
  assert.match(text, /lastSuccessDate/)
  assert.equal(readMaintenanceState(config).lastSuccessDate, '2026-12-04')
  writeFileSync(join(home, 'state/maintenance-state.json'), '{broken')
  assert.deepEqual(readMaintenanceState(config), emptyMaintenanceState())
})

test('周更锚点是最临近的 weeklyDay，且周更开关默认关闭', () => {
  const { config } = fixture({ weeklyDay: 0 })
  assert.equal(weeklyAnchor(config, '2026-12-04'), '2026-11-29')
  assert.equal(weeklyAnchor(config, '2026-12-06'), '2026-12-06')
  const state = emptyMaintenanceState()
  assert.deepEqual(weeklyDue(state, config, NOW), {
    due: false, reason: 'weekly-disabled', anchor: '2026-11-29',
  })
})

test('打开周更后在当周只补做，成功后不重复', () => {
  const { config } = fixture({ weeklyDay: 0, weeklyUpdateEnabled: true })
  const state = emptyMaintenanceState()
  assert.equal(weeklyDue(state, config, NOW).due, true)
  markWeeklyResult(state, { anchor: '2026-11-29', success: true })
  assert.equal(weeklyDue(state, config, NOW).reason, 'weekly-done')

  const failed = emptyMaintenanceState()
  for (let index = 0; index < 3; index += 1) markWeeklyResult(failed, { anchor: '2026-11-29', success: false })
  assert.equal(weeklyDue(failed, config, NOW).reason, 'weekly-exhausted')
})
