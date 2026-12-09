import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendCompletion } from '../src/host/maintenance/completions.js'
import { MaintenanceSessionWatcher } from '../src/host/maintenance/session-watcher.js'
import { normalizeConfig } from '../src/host/config.js'
import { readInternalSessions } from '../src/host/storage/index.js'

process.env.DSH_TA_CLEANUP_QUIET_MS = '10'
process.env.DSH_TA_CLEANUP_WAIT_MS = '10'

function fixture({
  success = true, preset = 'ta-maintenance', purpose = '', live = false, running = false,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ta-watcher-'))
  const dshHome = join(home, 'dsh')
  const sessionId = 'session-watch-test'
  const logDir = join(dshHome, 'sessions', '--home--', sessionId)
  mkdirSync(logDir, { recursive: true })
  writeFileSync(join(logDir, 'session.v4.jsonl.zstd'), 'x')
  if (preset === 'ta-maintenance') {
    appendCompletion({ taHome: home }, {
      sessionId,
      runId: 'r1',
      status: success ? 'ok' : 'failed',
      success,
      runDate: '2026-12-04',
    })
  }
  if (purpose) {
    mkdirSync(join(home, 'state'), { recursive: true })
    writeFileSync(join(home, 'state/internal-sessions.json'), JSON.stringify({ [sessionId]: purpose }))
  }
  const workspace = { id: 'w1', sessionIds: [sessionId], detachSession: async () => {} }
  const liveEntries = new Map()
  if (live) {
    liveEntries.set(sessionId, {
      detach() {
        liveEntries.delete(sessionId)
      },
    })
  }
  const ctx = {
    agentPresets: { presetForSession: () => preset },
    get(name) {
      if (name === 'sessions') {
        return { store: liveEntries, get: id => liveEntries.get(id)?.session }
      }
      if (name === 'agents') {
        return running
          ? { get: id => (id === sessionId ? { status: 'running' } : undefined) }
          : undefined
      }
      if (name === 'workspaceRegistry') return {
        list: () => [workspace],
        unarchiveSession: async () => {},
        unpinSession: async () => {},
      }
      if (name === 'sessionPersistence') {
        return { stat: async () => ({ location: { path: join(logDir, 'session.v4.jsonl.zstd') } }) }
      }
      if (name === 'sessionQuery') return { filterSessions: async () => [] }
      return undefined
    },
  }
  return {
    home,
    dshHome,
    sessionId,
    logDir,
    ctx,
    config: normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' }),
  }
}

async function withDshHome(f, run) {
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = f.dshHome
  try {
    await run()
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
}

function sessionOf(f, preset) {
  return { id: f.sessionId, header: { agentPreset: preset, cwd: f.home } }
}

test('watcher deletes maintenance session only after success record + completed turn', async () => {
  const f = fixture({ success: true })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta-maintenance'), {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), false)
    watcher.dispose()
  })
})

test('watcher keeps maintenance session when the completion record is not successful', async () => {
  const f = fixture({ success: false })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta-maintenance'), {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), true)
    watcher.dispose()
  })
})

test('watcher deletes a completed life session and clears its internal record', async () => {
  const f = fixture({ preset: 'ta', purpose: 'outing', success: false, live: true })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta'), {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), false)
    assert.deepEqual(readInternalSessions(f.config), {})
    watcher.dispose()
  })
})

test('watcher keeps a life session whose turn did not complete', async () => {
  const f = fixture({ preset: 'ta', purpose: 'heartbeat' })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta'), {
      type: 'turn/end',
      data: { reason: { kind: 'cancelled' } },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), true)
    assert.deepEqual(readInternalSessions(f.config), { [f.sessionId]: 'heartbeat' })
    watcher.dispose()
  })
})

test('watcher never deletes an ordinary Ta session that is not marked as internal', async () => {
  const f = fixture({ preset: 'ta', purpose: '', success: false })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta'), {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), true)
    watcher.dispose()
  })
})

test('watcher leaves internal records with other purposes alone', async () => {
  const f = fixture({ preset: 'ta', purpose: 'other' })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta'), {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), true)
    watcher.dispose()
  })
})

test('a new turn cancels the pending life-session deletion', async () => {
  const f = fixture({ preset: 'ta', purpose: 'heartbeat' })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    watcher.handle(sessionOf(f, 'ta'), {
      type: 'turn/end',
      data: { reason: { kind: 'completed' } },
    })
    watcher.handle(sessionOf(f, 'ta'), { type: 'turn/start' })
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(existsSync(f.logDir), true)
    watcher.dispose()
  })
})

test('startup recovery removes cold life sessions left by a previous process', async () => {
  const f = fixture({ preset: 'ta', purpose: 'outing' })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    await watcher.recover()
    assert.equal(existsSync(f.logDir), false)
    assert.deepEqual(readInternalSessions(f.config), {})
    watcher.dispose()
  })
})

test('startup recovery removes an idle live life session', async () => {
  const f = fixture({ preset: 'ta', purpose: 'heartbeat', live: true })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    await watcher.recover()
    assert.equal(existsSync(f.logDir), false)
    assert.deepEqual(readInternalSessions(f.config), {})
    watcher.dispose()
  })
})

test('startup recovery keeps a life session whose agent is running', async () => {
  const f = fixture({ preset: 'ta', purpose: 'heartbeat', live: true, running: true })
  await withDshHome(f, async () => {
    const watcher = new MaintenanceSessionWatcher({ ctx: f.ctx, config: f.config })
    await watcher.recover()
    assert.equal(existsSync(f.logDir), true)
    assert.deepEqual(readInternalSessions(f.config), { [f.sessionId]: 'heartbeat' })
    watcher.dispose()
  })
})
