import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendCompletion } from '../src/host/maintenance/completions.js'
import { MaintenanceSessionWatcher } from '../src/host/maintenance/session-watcher.js'

process.env.DSH_TA_CLEANUP_QUIET_MS = '10'
process.env.DSH_TA_CLEANUP_WAIT_MS = '10'

function fixture(success) {
  const home = mkdtempSync(join(tmpdir(), 'ta-watcher-'))
  const dshHome = join(home, 'dsh')
  const sessionId = 'session-watch-test'
  const logDir = join(dshHome, 'sessions', '--home--', sessionId)
  mkdirSync(logDir, { recursive: true })
  writeFileSync(join(logDir, 'session.v4.jsonl.zstd'), 'x')
  appendCompletion({ taHome: home }, { sessionId, runId: 'r1', status: success ? 'ok' : 'failed', success, runDate: '2026-12-04' })
  const workspace = { id: 'w1', sessionIds: [sessionId], detachSession: async () => {} }
  const ctx = {
    agentPresets: { presetForSession: () => 'ta-maintenance' },
    get(name) {
      if (name === 'sessions') return { store: new Map(), get: () => undefined }
      if (name === 'workspaceRegistry') return {
        list: () => [workspace],
        unarchiveSession: async () => {},
        unpinSession: async () => {},
      }
      if (name === 'sessionPersistence') return { stat: async () => ({ location: { path: join(logDir, 'session.v4.jsonl.zstd') } }) }
      if (name === 'sessionQuery') return { filterSessions: async () => [] }
      return undefined
    },
  }
  return { home, dshHome, sessionId, logDir, ctx }
}

test('watcher deletes only after success record + completed turn', async () => {
  const old = process.env.DSH_HOME
  const f = fixture(true)
  process.env.DSH_HOME = f.dshHome
  try {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: { taHome: f.home, timezone: 'Asia/Shanghai' } })
    const session = { id: f.sessionId, header: { agentPreset: 'ta-maintenance', cwd: f.home } }
    watcher.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), false)
    watcher.dispose()
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
})

test('watcher keeps the session when the completion record is not successful', async () => {
  const old = process.env.DSH_HOME
  const f = fixture(false)
  process.env.DSH_HOME = f.dshHome
  try {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: { taHome: f.home, timezone: 'Asia/Shanghai' } })
    const session = { id: f.sessionId, header: { agentPreset: 'ta-maintenance', cwd: f.home } }
    watcher.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), true)
    watcher.dispose()
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
})
