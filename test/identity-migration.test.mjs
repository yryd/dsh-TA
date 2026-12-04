import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { personaText } from '../identity.js'
import { isTaSession } from '../gates.js'
import { normalizeConfig } from '../config.js'
import { confirmLegacyUser, detectLegacyHome, migrateHome, readMigrationState } from '../settings/migration.js'

function fixture(t, { imSessions = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-id-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  mkdirSync(join(home, 'self'), { recursive: true })
  mkdirSync(join(home, '认识'), { recursive: true })
  writeFileSync(join(home, 'SOUL.md'), '人格文本')
  writeFileSync(join(home, 'self/ME.md'), '自我文本')
  writeFileSync(join(home, 'RECENT-MEMORY.md'), '最近文本')
  writeFileSync(join(home, '认识/USER.md'), '认识文本')
  const imDir = join(root, 'im-connect')
  let raw = {
    taHome: home,
    timezone: 'Asia/Shanghai',
    imConnectDir: imDir,
    addressAs: '小禾',
  }
  if (imSessions.length > 0) {
    mkdirSync(imDir, { recursive: true })
    writeFileSync(join(imDir, 'channels.json'), JSON.stringify({
      channels: Object.fromEntries(imSessions.map((id, index) => [
        `feishu_${index}`,
        { id: `feishu_${index}`, cwd: home, agentPreset: 'ta', privateAccess: 'approved', groupAccess: 'disabled', enabled: true },
      ])),
    }))
    writeFileSync(join(imDir, 'sessions.json'), JSON.stringify({
      bindings: { sessionId: imSessions[0] },
      [`feishu_0:dm:chat`]: { channel: 'feishu_0', sessionId: imSessions[0] },
      ...(imSessions[1] ? { [`feishu_1:dm:chat`]: { channel: 'feishu_1', sessionId: imSessions[1] } } : {}),
    }))
  }
  const ctx = { agentPresets: { presetForSession: () => 'ta' } }
  const config = normalizeConfig(raw)
  return { root, home, ctx, config, raw }
}

const taSession = home => ({ id: 's1', header: { cwd: home } })
const imSession = home => ({ id: 'dsh-im-session-1', header: { cwd: home } })

test('IM owner 模式注入四件套与称呼', t => {
  const { home, ctx, config } = fixture(t)
  const text = personaText(ctx, imSession(home), config)
  assert.match(text, /人格文本/)
  assert.match(text, /自我文本/)
  assert.match(text, /最近文本/)
  assert.match(text, /认识文本/)
  assert.match(text, /小禾/)
})

test('IM reduced 模式只注入 SOUL，不泄漏 self/RECENT/认识/称呼', t => {
  const { home, ctx, raw } = fixture(t, { imSessions: ['dsh-im-session-1', 'dsh-im-session-2'] })
  const config = normalizeConfig({ ...raw, imOwnerOnly: true })
  const text = personaText(ctx, imSession(home), config)
  assert.match(text, /人格文本/)
  assert.doesNotMatch(text, /自我文本/)
  assert.doesNotMatch(text, /最近文本/)
  assert.doesNotMatch(text, /认识文本/)
  assert.doesNotMatch(text, /小禾/)
})

test('imOwnerOnly=false 时 Web 会话不受影响，IM 会话 reduced', t => {
  const { home, ctx, raw } = fixture(t)
  const config = normalizeConfig({ ...raw, imOwnerOnly: false })
  const web = personaText(ctx, taSession(home), config)
  assert.match(web, /自我文本/)
  const im = personaText(ctx, imSession(home), config)
  assert.doesNotMatch(im, /自我文本/)
})

test('只有旧 self/我.md 时回退读取', t => {
  const { home, ctx, config } = fixture(t)
  rmSync(join(home, 'self/ME.md'))
  writeFileSync(join(home, 'self/我.md'), '旧的自述')
  const text = personaText(ctx, taSession(home), config)
  assert.match(text, /# 我对自己的理解\n旧的自述/)
})

test('SOUL 指向家外 symlink 时不会读出外部内容', t => {
  const { root, home, ctx, config } = fixture(t)
  writeFileSync(join(root, 'secret.md'), '外部秘密')
  rmSync(join(home, 'SOUL.md'))
  symlinkSync(join(root, 'secret.md'), join(home, 'SOUL.md'))
  const text = personaText(ctx, taSession(home), config)
  assert.doesNotMatch(text, /外部秘密/)
})

test('非 ta 会话不注入身份', t => {
  const { home, config } = fixture(t)
  const text = personaText({ agentPresets: { presetForSession: () => 'code' } }, taSession(home), config)
  assert.equal(text, '')
  assert.equal(isTaSession({ agentPresets: { presetForSession: () => 'code' } }, taSession(home), config), false)
})

test('migrateHome 复制旧 MEMORY/self，保留旧文件，清理旧回顾任务', async t => {
  const { root, home, config } = fixture(t)
  rmSync(join(home, 'self/ME.md'))
  rmSync(join(home, '认识/USER.md'))
  writeFileSync(join(home, 'self/我.md'), '旧 self 全文')
  writeFileSync(join(home, 'MEMORY.md'), '旧 MEMORY 全文')
  writeFileSync(join(home, 'USER.md'), '旧 USER 全文')
  const deleted = []
  const ctx = {
    get(name) {
      if (name !== 'schedule') return undefined
      return {
        async catalog() {
          return [
            { id: 'review-1', title: 'Ta 夜间回顾', status: 'active', target: { kind: 'new_once', create: { cwd: home } } },
            { id: 'user-1', title: '喝水', status: 'active', target: { kind: 'new_once', create: { cwd: home } } },
          ]
        },
        async edit(request) {
          if (request?.action === 'delete') {
            deleted.push(request.id)
            return { id: request.id, deleted: true }
          }
          return { id: request?.id, deleted: false }
        },
      }
    },
  }
  const result = await migrateHome({ config, ctx, logger: { info() {}, warn() {} } })
  assert.equal(result.state.legacySelfMoved, true)
  assert.equal(result.state.legacyMemoryMoved, true)
  assert.equal(result.state.legacyUserPresent, true)
  assert.equal(result.state.reviewScheduleRemoved, true)
  assert.deepEqual(deleted, ['review-1'])
  assert.equal(readFileSync(join(home, 'self/ME.md'), 'utf8'), '旧 self 全文')
  assert.equal(readFileSync(join(home, '认识/USER.md'), 'utf8'), '旧 MEMORY 全文')
  // 旧文件一个都不删。
  assert.equal(readFileSync(join(home, 'self/我.md'), 'utf8'), '旧 self 全文')
  assert.equal(readFileSync(join(home, 'MEMORY.md'), 'utf8'), '旧 MEMORY 全文')
  assert.equal(readFileSync(join(home, 'USER.md'), 'utf8'), '旧 USER 全文')
  assert.equal(existsSync(join(home, 'state/migration.json')), true)
  // 重复执行保持幂等。
  const again = await migrateHome({ config, ctx, logger: { info() {}, warn() {} } })
  assert.equal(again.migrated, false)
})

test('目标已有内容时不覆盖，写 legacy 副本并记 warning', async t => {
  const { home, config } = fixture(t)
  writeFileSync(join(home, 'self/我.md'), '旧 self')
  writeFileSync(join(home, 'MEMORY.md'), '旧 MEMORY')
  writeFileSync(join(home, 'self/ME.md'), '新 self 已有')
  writeFileSync(join(home, '认识/USER.md'), '新认识已有')
  const result = await migrateHome({ config, ctx: { get: () => undefined }, logger: { info() {}, warn() {} } })
  assert.equal(readFileSync(join(home, 'self/ME.md'), 'utf8'), '新 self 已有')
  assert.equal(readFileSync(join(home, '认识/USER.md'), 'utf8'), '新认识已有')
  assert.equal(readFileSync(join(home, 'legacy/self-我.md'), 'utf8'), '旧 self')
  assert.equal(readFileSync(join(home, 'legacy/MEMORY.md'), 'utf8'), '旧 MEMORY')
  assert.ok(result.warnings.some(message => message.includes('legacy/self-我.md')))
  assert.ok(result.warnings.some(message => message.includes('legacy/MEMORY.md')))
})

test('detectLegacyHome 只认旧文件', t => {
  const { home } = fixture(t)
  rmSync(join(home, 'self/ME.md'))
  rmSync(join(home, '认识/USER.md'))
  assert.equal(detectLegacyHome(home), false)
  writeFileSync(join(home, 'USER.md'), '旧')
  assert.equal(detectLegacyHome(home), true)
  assert.equal(detectLegacyHome('/tmp/definitely-not-exist-ta'), false)
})

test('confirmLegacyUser 支持三种去向，且只写用户明确选择的内容', t => {
  const { home, ctx, config } = fixture(t)
  writeFileSync(join(home, 'USER.md'), '旧用户全文')
  mkdirSync(join(home, 'state'), { recursive: true })
  writeFileSync(join(home, 'state/migration.json'), JSON.stringify({
    version: 1, legacyUserPresent: true, legacyUserConfirmed: false, warnings: [],
  }))

  const recognize = confirmLegacyUser(config, { destination: 'recognize' })
  assert.equal(recognize.confirmed, true)
  assert.equal(readMigrationState(config).legacyUserConfirmed, true)
  assert.match(readFileSync(join(home, '认识/USER.md'), 'utf8'), /旧用户全文/)

  writeFileSync(join(home, 'SOUL.md'), '人格文本\n\n## 我遵守的规则\n')
  confirmLegacyUser(config, { destination: 'soul', soulRules: '晚上十点后不谈工作' })
  assert.match(readFileSync(join(home, 'SOUL.md'), 'utf8'), /晚上十点后不谈工作/)

  const address = confirmLegacyUser(config, { destination: 'address', addressAs: '小禾' })
  assert.ok(address.statements.length > 0)
  assert.equal(readMigrationState(config).legacyUserConfirmed, true)
})

test('迁移警告与 legacy 标记进入 migration.json', async t => {
  const { home, config } = fixture(t)
  writeFileSync(join(home, 'MEMORY.md'), '旧 MEMORY')
  await migrateHome({ config, ctx: { get: () => undefined }, logger: { info() {}, warn() {} } })
  const state = readMigrationState(config)
  assert.ok(Array.isArray(state.warnings))
  assert.equal(state.legacyUserPresent, false)
})
