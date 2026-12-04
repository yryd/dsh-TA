import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { recentJurisdiction } from '../src/host/jurisdiction.js'

test('recent jurisdiction filters by mtime and sorts newest first', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-recent-'))
  mkdirSync(join(root, 'project', 'nested'), { recursive: true })
  const oldPath = join(root, 'project', 'old.md')
  const newPath = join(root, 'project', 'nested', 'new.md')
  writeFileSync(oldPath, 'old')
  writeFileSync(newPath, 'new')
  const old = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000)
  utimesSync(oldPath, old, old)
  const output = recentJurisdiction({ jurisdictions: [root] }, { path: 'project', days: 2, limit: 10 })
  assert.match(output, /new\.md/)
  assert.doesNotMatch(output, /old\.md/)
})

test('recent conversations include today and exclude old', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-recent-conv-'))
  const now = Date.now()
  const ctx = {
    get: name => name === 'sessionQuery' ? {
      filterSessions: async () => [
        { header: { id: 'today-session', cwd: dir, origin: undefined } },
        { header: { id: 'old-session', cwd: dir, origin: undefined } },
      ],
      readSession: async id => id === 'today-session'
        ? {
          events: [
            { type: 'user/message', seq: 1, time: now, data: { id: 'u', role: 'user', content: [{ type: 'text', text: '今天的进展' }], source: { kind: 'user' } } },
            { type: 'assistant/message', seq: 2, time: now, data: { message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: '继续做辖区读取' }] } } },
          ],
        }
        : { events: [{ type: 'user/message', seq: 1, time: now - 5 * 86400000, data: { id: 'old', role: 'user', content: [{ type: 'text', text: '旧的' }], source: { kind: 'user' } } }] },
    } : undefined,
  }
  const { recentConversations } = await import('../src/host/jurisdiction.js')
  const rows = await recentConversations(ctx, { jurisdictions: [dir], timezone: 'Asia/Shanghai' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0].id, 'today-session')
  assert.match(rows[0].preview, /辖区读取/)
})

