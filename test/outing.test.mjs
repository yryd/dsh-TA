import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { finishOuting, startOuting } from '../src/host/state/index.js'

test('outing start/finish writes one record, inbox, and clears the active trip', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-'))
  const config = { taHome: dir, timezone: 'Asia/Shanghai' }
  assert.match(startOuting(config, { destination: '计算化学论坛', purpose: '看 VMD 报错' }), /出门开始/)
  assert.match(startOuting(config, { destination: '第二个地方' }), /已有出门进行中/)
  const relative = finishOuting(config, {
    seen: '有人提到 VMD 的 Tcl 报错和 GPU 有关。',
    judgment: '这只能当线索，不能当事实。',
    followups: '回头查一下 VMD 版本。',
  })
  assert.match(relative, /^outings\/\d{4}-\d{2}-\d{2}-/)
  const body = readFileSync(join(dir, relative), 'utf8')
  assert.match(body, /untrusted: true/)
  assert.match(body, /## 看到/)
  assert.match(body, /## 我的判断/)
  const inbox = readFileSync(join(dir, 'inbox', relative.split('/').at(-1)), 'utf8')
  assert.match(inbox, /VMD 版本/)
  const state = JSON.parse(readFileSync(join(dir, 'state', 'outing.json'), 'utf8'))
  assert.equal(state.active, null)
})

test('cleanup removes only reviewed earlier-day outings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-cleanup-'))
  const { mkdirSync, writeFileSync, existsSync } = await import('node:fs')
  const { cleanupOutings } = await import('../src/host/state/index.js')
  mkdirSync(join(dir, 'outings'), { recursive: true })
  mkdirSync(join(dir, 'diary'), { recursive: true })
  writeFileSync(join(dir, 'outings', '2026-12-01-old.md'), 'old')
  writeFileSync(join(dir, 'outings', '2026-12-02-current.md'), 'current')
  writeFileSync(join(dir, 'diary', '2026-12-01.md'), 'reviewed')
  const removed = cleanupOutings({ taHome: dir, timezone: 'Asia/Shanghai' })
  assert.equal(removed, 1)
  assert.equal(existsSync(join(dir, 'outings', '2026-12-01-old.md')), false)
  assert.equal(existsSync(join(dir, 'outings', '2026-12-02-current.md')), true)
})
