import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findSayTarget, readFeishuBindings } from '../src/host/im/bindings.js'
import { sayToFeishu } from '../src/host/im/say.js'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-im-'))
  const imDir = join(dir, 'im')
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify({}), { flag: 'w' })
  return { dir, imDir }
}

test('findSayTarget prefers the current DM and otherwise newest Ta binding', () => {
  const { dir } = fixture()
  const home = join(dir, 'home')
  const imDir = join(dir, 'im')
  const bindings = {
    'feishu:dm:current': {
      channel: 'feishu_test', agentPreset: 'ta', cwd: home, sessionId: 'current', updatedAt: '2026-01-01T00:00:00Z',
    },
    'feishu:dm:older': {
      channel: 'feishu_test', agentPreset: 'ta', cwd: home, sessionId: 'older', updatedAt: '2025-01-01T00:00:00Z',
    },
    'feishu:dm:newer': {
      channel: 'feishu_test', agentPreset: 'ta', cwd: home, sessionId: 'newer', updatedAt: '2026-02-01T00:00:00Z',
    },
    'telegram:dm:other': {
      channel: 'telegram', agentPreset: 'ta', cwd: home, sessionId: 'other', updatedAt: '2027-01-01T00:00:00Z',
    },
  }
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify(bindings))
  const config = { taHome: home, imConnectDir: imDir }
  // findSayTarget resolves the current DM even if another target is newer.
  assert.equal(findSayTarget({ ...config, imConnectDir: dir }, 'current').sessionId, 'current')
  // A non-current caller gets the newest matching Feishu Ta binding.
  assert.equal(findSayTarget({ ...config, imConnectDir: dir }, 'web').sessionId, 'newer')
  assert.equal(readFeishuBindings({ ...config, imConnectDir: dir }).length, 4)
})

test('sayToFeishu skips a running target and follows up an idle target', async () => {
  const { dir } = fixture()
  const bindings = {
    'feishu:dm:one': {
      channel: 'feishu_test', agentPreset: 'ta', cwd: dir, sessionId: 'session-a', updatedAt: '2026-01-01T00:00:00Z',
    },
  }
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify(bindings))
  const config = { taHome: dir, imConnectDir: dir }
  const calls = []
  const ctx = {
    get: name => name === 'sessionController' ? {
      resolveAgent: async id => ({
        agent: {
          status: id === 'session-a' ? 'running' : 'idle',
          followup: async payload => { calls.push({ id, payload }) },
        },
      }),
    } : undefined,
  }
  assert.match(await sayToFeishu(ctx, config, 'web', '测试'), /运行/)
  assert.equal(calls.length, 0)
  // Switch the target to idle and verify one followup.
  const idleCtx = { get: () => ({ resolveAgent: async () => ({ agent: { status: 'idle', followup: async payload => calls.push(payload) } }) }) }
  assert.match(await sayToFeishu(idleCtx, config, 'web', '测试'), /已交给/)
  assert.equal(calls.length, 1)
})

test('malformed binding JSON fails clearly', () => {
  const { dir } = fixture()
  writeFileSync(join(dir, 'sessions.json'), '{')
  assert.throws(() => readFeishuBindings({ imConnectDir: dir }), /无法读取/)
})

test('imModeFor：关闭 imOwnerOnly 或多私聊绑定降级为 reduced', async () => {
  const { imModeFor } = await import('../src/host/settings/im.js')
  const { mkdirSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-immode-'))
  const home = join(dir, 'home')
  const imDir = join(dir, 'im')
  mkdirSync(imDir, { recursive: true })
  const channels = {
    channels: {
      feishu_a: { id: 'feishu_a', cwd: home, agentPreset: 'ta', privateAccess: 'approved', groupAccess: 'disabled', enabled: true },
    },
  }
  writeFileSync(join(imDir, 'channels.json'), JSON.stringify(channels))
  writeFileSync(join(imDir, 'sessions.json'), JSON.stringify({
    'feishu_a:dm:one': { channel: 'feishu_a', sessionId: 's1' },
  }))
  const config = { taHome: home, imConnectDir: imDir, imOwnerOnly: true }
  assert.equal(imModeFor(config), 'owner')
  assert.equal(imModeFor({ ...config, imOwnerOnly: false }), 'reduced')

  channels.channels.feishu_b = { ...channels.channels.feishu_a, id: 'feishu_b' }
  writeFileSync(join(imDir, 'channels.json'), JSON.stringify(channels))
  writeFileSync(join(imDir, 'sessions.json'), JSON.stringify({
    'feishu_a:dm:one': { channel: 'feishu_a', sessionId: 's1' },
    'feishu_b:dm:two': { channel: 'feishu_b', sessionId: 's2' },
  }))
  assert.equal(imModeFor(config), 'reduced')
})
