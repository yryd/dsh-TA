import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupSession, readCleanupQueue } from '../src/host/maintenance/session-cleanup.js'

process.env.DSH_TA_CLEANUP_WAIT_MS = '10'

function fixture({ liveDetach = true } = {}) {
  const dshHome = mkdtempSync(join(tmpdir(), 'ta-cleanup-'))
  const home = join(dshHome, 'home')
  const sessionId = 'session-cleanup-test'
  const project = join(dshHome, 'sessions', '--proj--')
  const logDir = join(project, sessionId)
  const logFile = join(logDir, 'session.v4.jsonl.zstd')
  const projCache = join(dshHome, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
  const rewind = join(dshHome, 'rewind-snapshots', sessionId)
  mkdirSync(logDir, { recursive: true })
  writeFileSync(logFile, 'x')
  mkdirSync(join(dshHome, 'storages', 'session_projcache', 'sessions'), { recursive: true })
  writeFileSync(projCache, '{}')
  mkdirSync(rewind, { recursive: true })
  writeFileSync(join(rewind, 'x'), 'x')
  const calls = { detached: [], archived: 0, unarchived: 0, unpinned: 0 }
  const workspace = {
    id: 'ws-1',
    sessionIds: [sessionId],
    async detachSession(id) {
      calls.detached.push(id)
      this.sessionIds = this.sessionIds.filter(item => item !== id)
    },
  }
  const live = new Map([[sessionId, liveDetach ? { detach() { live.delete(sessionId) } } : {}]])
  const ctx = {
    get(name) {
      if (name === 'sessions') return { store: live, get: id => live.get(id) }
      if (name === 'workspaceRegistry') return {
        list: () => [workspace],
        unarchiveSession: async () => { calls.unarchived += 1 },
        unpinSession: async () => { calls.unpinned += 1 },
        archiveSession: async () => { calls.archived += 1 },
      }
      if (name === 'sessionPersistence') return { stat: async () => ({ location: { path: logFile } }) }
      if (name === 'sessionQuery') return { filterSessions: async () => [] }
      return undefined
    },
  }
  return { dshHome, home, sessionId, logDir, logFile, projCache, rewind, ctx, calls, config: { taHome: home } }
}

test('cleanup removes log, caches, live session, workspace and archive references', async () => {
  const old = process.env.DSH_HOME
  const f = fixture()
  process.env.DSH_HOME = f.dshHome
  try {
    const result = await cleanupSession({ ctx: f.ctx, config: f.config, sessionId: f.sessionId })
    assert.equal(result.status, 'deleted')
    assert.equal(existsSync(f.logDir), false)
    assert.equal(existsSync(f.projCache), false)
    assert.equal(existsSync(f.rewind), false)
    assert.deepEqual(f.calls.detached, [f.sessionId])
    assert.equal(f.calls.unarchived, 1)
    assert.equal(f.calls.unpinned, 1)
    assert.equal(f.ctx.get('sessions').get(f.sessionId), undefined)
    assert.deepEqual(readCleanupQueue(f.config), [])
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
})

test('no internal detach leaves files and queues a cold cleanup', async () => {
  const old = process.env.DSH_HOME
  const f = fixture({ liveDetach: false })
  process.env.DSH_HOME = f.dshHome
  try {
    const result = await cleanupSession({ ctx: f.ctx, config: f.config, sessionId: f.sessionId })
    assert.equal(result.status, 'pending')
    assert.equal(existsSync(f.logDir), true)
    assert.deepEqual(readCleanupQueue(f.config), [f.sessionId])
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
})
