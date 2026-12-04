import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readImState } from '../src/host/settings/im.js'

const PACKAGE = '@michengai/dsh-im-connect'
const activeCtx = { get: name => name === 'loader' ? { entries: function* () { yield { options: { name: PACKAGE }, fiber: {} } } } : undefined }
const inactiveCtx = { get: name => name === 'loader' ? { entries: function* () { yield { options: { name: PACKAGE }, disabled: true } } } : undefined }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-im-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  const imDir = join(root, 'im')
  return { root, home, imDir, config: { taHome: home, imConnectDir: imDir } }
}

function writeChannels(imDir, channels) {
  mkdirSync(imDir, { recursive: true })
  writeFileSync(join(imDir, 'channels.json'), JSON.stringify({ version: 2, channels }))
}

function writeSessions(imDir, sessions) {
  mkdirSync(imDir, { recursive: true })
  writeFileSync(join(imDir, 'sessions.json'), JSON.stringify(sessions))
}

function channel(home, overrides = {}) {
  return {
    platform: 'feishu', name: '塔塔', cwd: home, agentPreset: 'ta',
    privateAccess: 'approved', groupAccess: 'disabled', enabled: true,
    config: { appId: 'cli_test', appSecret: 'SECRET-APP-SECRET' },
    ...overrides,
  }
}

test('没有配置时是 not-configured，且不报错', t => {
  const { home, config } = fixture(t)
  const state = readImState(config, activeCtx)
  assert.equal(state.pluginActive, true)
  assert.equal(state.configured, false)
  assert.equal(state.compatible, false)
  assert.equal(state.state, 'not-configured')
  assert.deepEqual(state.accounts, [])
  assert.deepEqual(readImState({ taHome: home }, inactiveCtx).accounts, [])
})

test('有配置但插件未启用时不能显示已连接，配置保留', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  const state = readImState(config, inactiveCtx)
  assert.equal(state.configured, true)
  assert.equal(state.pluginActive, false)
  assert.equal(state.installed, false)
  assert.equal(state.compatible, false)
  assert.equal(state.state, 'plugin-inactive')
  assert.equal(readFileSync(join(imDir, 'channels.json'), 'utf8').includes('feishu_abc'), true)
})

test('插件启用 + 兼容账号：只返回安全字段并识别 DM 绑定', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  writeSessions(imDir, {
    'feishu_abc:dm:oc_123': {
      sessionId: 'dsh-im-session-123', channel: 'feishu_abc', kind: 'dm', chatId: 'oc_123', cwd: '/tmp/elsewhere',
    },
  })
  const state = readImState(config, activeCtx)
  assert.equal(state.installed, true)
  assert.equal(state.compatible, true)
  assert.equal(state.state, 'ready')
  assert.equal('error' in state, false)
  assert.equal(state.accounts.length, 1)
  assert.deepEqual(state.accounts[0], {
    id: 'feishu_abc', name: '塔塔', platform: 'feishu', compatible: true,
    cwd: home, agentPreset: 'ta', privateAccess: 'approved', groupAccess: 'disabled',
    bound: true, reasons: [],
  })
  const serialized = JSON.stringify(state)
  for (const forbidden of ['SECRET-APP-SECRET', 'appSecret', 'dsh-im-session-123', 'sessionId', 'chatId', 'oc_123', 'appId']) {
    assert.equal(serialized.includes(forbidden), false, `不应返回 ${forbidden}`)
  }
})

test('cwd 经 realpath 归一化后仍判定兼容', t => {
  const { root, home, imDir, config } = fixture(t)
  const alias = join(root, 'home-alias')
  symlinkSync(home, alias)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc', cwd: alias }) })
  assert.equal(readImState(config, activeCtx).compatible, true)
})

test('TA 家不存在时不兼容，即使账号 cwd 字符串相同', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  const state = readImState({ ...config, taHome: join(config.taHome, 'missing') }, activeCtx)
  assert.equal(state.compatible, false)
  assert.deepEqual(state.accounts[0].reasons, ['TA 家不存在'])
})

test('不兼容账号逐项列出原因，bound 与兼容性独立', t => {
  const { root, home, imDir, config } = fixture(t)
  writeChannels(imDir, {
    feishu_abc: channel(home, {
      id: 'feishu_abc', cwd: join(root, 'other'), agentPreset: 'other',
      groupAccess: 'all', privateAccess: 'all', enabled: false,
    }),
  })
  writeSessions(imDir, { 'feishu_abc:dm:oc_1': { channel: 'feishu_abc' } })
  const state = readImState(config, activeCtx)
  assert.equal(state.installed, true)
  assert.equal(state.compatible, false)
  assert.equal(state.accounts[0].compatible, false)
  assert.equal(state.accounts[0].bound, true)
  assert.deepEqual(state.accounts[0].reasons, [
    '工作目录不是 TA 的家', '没有使用 ta 预设', '群聊权限没有关闭', '私聊权限不是仅批准用户', '账号已停用',
  ])
})

test('channels/sessions 解析失败返回 error 文案而不是抛错', t => {
  const { home, imDir, config } = fixture(t)
  mkdirSync(imDir, { recursive: true })
  writeFileSync(join(imDir, 'channels.json'), '{')
  const broken = readImState(config, activeCtx)
  assert.equal(broken.configured, true)
  assert.equal(broken.state, 'error')
  assert.match(broken.error, /channels\.json/)

  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  writeFileSync(join(imDir, 'sessions.json'), '{')
  const sessionsBroken = readImState(config, activeCtx)
  assert.match(sessionsBroken.error, /sessions\.json/)
  assert.equal(sessionsBroken.accounts[0].bound, false)
  assert.equal(sessionsBroken.accounts[0].compatible, true)
})
