import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readImState } from '../src/host/settings/im.js'

/** 每个用例一个临时目录，绝不读取真实 ~/.dsh/dsh-im-connect。 */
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
    platform: 'feishu',
    name: '塔塔',
    cwd: home,
    agentPreset: 'ta',
    privateAccess: 'approved',
    groupAccess: 'disabled',
    enabled: true,
    config: { appId: 'cli_test', appSecret: 'SECRET-APP-SECRET' },
    ...overrides,
  }
}

test('没有 im-connect 目录时视为未安装且不报错', t => {
  const { home, config } = fixture(t)
  assert.deepEqual(readImState(config), { installed: false, compatible: false, accounts: [] })
  // config 不完整时也不抛错。
  assert.deepEqual(readImState({ taHome: home }), { installed: false, compatible: false, accounts: [] })
})

test('目录存在但没有 channels.json 时 installed 按目录判断', t => {
  const { imDir, config } = fixture(t)
  mkdirSync(imDir, { recursive: true })
  assert.deepEqual(readImState(config), { installed: true, compatible: false, accounts: [] })
})

test('兼容账号只返回安全字段，并识别 DM 绑定且不修改文件', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  writeSessions(imDir, {
    'feishu_abc:dm:oc_123': {
      sessionId: 'dsh-im-session-123',
      channel: 'feishu_abc',
      kind: 'dm',
      chatId: 'oc_123',
      cwd: '/tmp/elsewhere',
    },
  })
  const channelsBefore = readFileSync(join(imDir, 'channels.json'), 'utf8')
  const sessionsBefore = readFileSync(join(imDir, 'sessions.json'), 'utf8')

  const state = readImState(config)
  assert.equal(state.installed, true)
  assert.equal(state.compatible, true)
  assert.equal('error' in state, false)
  assert.equal(state.accounts.length, 1)
  assert.deepEqual(state.accounts[0], {
    id: 'feishu_abc',
    name: '塔塔',
    platform: 'feishu',
    compatible: true,
    cwd: home,
    agentPreset: 'ta',
    privateAccess: 'approved',
    groupAccess: 'disabled',
    bound: true,
    reasons: [],
  })
  // 绝不返回 appSecret / config / chatId / sessionId 等内部字段。
  const serialized = JSON.stringify(state)
  for (const forbidden of [
    'SECRET-APP-SECRET', 'appSecret', 'dsh-im-session-123', 'sessionId', 'chatId', 'oc_123', 'appId',
  ]) {
    assert.equal(serialized.includes(forbidden), false, `不应返回 ${forbidden}`)
  }
  // 只读：不修改 im-connect 文件。
  assert.equal(readFileSync(join(imDir, 'channels.json'), 'utf8'), channelsBefore)
  assert.equal(readFileSync(join(imDir, 'sessions.json'), 'utf8'), sessionsBefore)
})

test('cwd 经 realpath 归一化后仍判定兼容', t => {
  const { root, home, imDir, config } = fixture(t)
  const alias = join(root, 'home-alias')
  symlinkSync(home, alias)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc', cwd: alias }) })
  const state = readImState(config)
  assert.equal(state.compatible, true)
  assert.deepEqual(state.accounts[0].reasons, [])
})

test('不兼容账号逐项列出原因，bound 与兼容性独立', t => {
  const { root, home, imDir, config } = fixture(t)
  writeChannels(imDir, {
    feishu_abc: channel(home, {
      id: 'feishu_abc',
      cwd: join(root, 'other'),
      agentPreset: 'other',
      groupAccess: 'all',
      privateAccess: 'all',
      enabled: false,
    }),
  })
  writeSessions(imDir, { 'feishu_abc:dm:oc_1': { channel: 'feishu_abc' } })
  const state = readImState(config)
  assert.equal(state.installed, true)
  assert.equal(state.compatible, false)
  assert.equal(state.accounts.length, 1)
  assert.equal(state.accounts[0].compatible, false)
  assert.equal(state.accounts[0].bound, true)
  assert.deepEqual(state.accounts[0].reasons, [
    '工作目录不是 TA 的家',
    '没有使用 ta 预设',
    '群聊权限没有关闭',
    '私聊权限不是仅批准用户',
    '账号已停用',
  ])
})

test('channels.json 解析失败返回 error 文案而不是抛错', t => {
  const { imDir, config } = fixture(t)
  mkdirSync(imDir, { recursive: true })
  writeFileSync(join(imDir, 'channels.json'), '{')
  const state = readImState(config)
  assert.equal(state.installed, true)
  assert.equal(state.compatible, false)
  assert.deepEqual(state.accounts, [])
  assert.match(state.error, /channels\.json/)
})

test('sessions.json 解析失败返回 error 文案但保留账号列表', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  writeFileSync(join(imDir, 'sessions.json'), '{')
  const state = readImState(config)
  assert.equal(state.installed, true)
  assert.match(state.error, /sessions\.json/)
  assert.equal(state.accounts.length, 1)
  assert.equal(state.accounts[0].bound, false)
  assert.equal(state.accounts[0].compatible, true)
})

test('sessions.json 缺失是正常情况：bound=false 且无 error', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  const state = readImState(config)
  assert.equal('error' in state, false)
  assert.equal(state.accounts[0].bound, false)
  assert.equal(state.compatible, true)
})

test('非对象频道条目被忽略，缺少名称时回退到 id', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, {
    bad: 'not-a-channel',
    feishu_xyz: {
      cwd: home,
      agentPreset: 'ta',
      privateAccess: 'approved',
      groupAccess: 'disabled',
    },
  })
  const state = readImState(config)
  assert.equal(state.accounts.length, 1)
  assert.equal(state.accounts[0].id, 'feishu_xyz')
  assert.equal(state.accounts[0].name, 'feishu_xyz')
  assert.equal(state.accounts[0].platform, 'feishu')
  assert.equal(state.accounts[0].compatible, true)
})

test('DM 绑定也接受 sessions 记录内的 channel 字段', t => {
  const { home, imDir, config } = fixture(t)
  writeChannels(imDir, { feishu_abc: channel(home, { id: 'feishu_abc' }) })
  writeSessions(imDir, { 'legacy:dm:oc_9': { channel: 'feishu_abc' } })
  assert.equal(readImState(config).accounts[0].bound, true)
})
