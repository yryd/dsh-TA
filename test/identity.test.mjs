import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { isTaSession } from '../src/host/gates.js'
import { personaText } from '../src/host/identity.js'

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
  const raw = { taHome: home, timezone: 'Asia/Shanghai', imConnectDir: imDir, addressAs: '小禾' }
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
  return { root, home, ctx, raw, config: normalizeConfig(raw) }
}

const taSession = home => ({ id: 's1', header: { cwd: home } })
const imSession = home => ({ id: 'dsh-im-session-1', header: { cwd: home } })

test('IM owner 模式注入人格与记忆文件与称呼', t => {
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

test('只读 self/ME.md，不再回退 self/我.md', t => {
  const { home, ctx, config } = fixture(t)
  rmSync(join(home, 'self/ME.md'))
  writeFileSync(join(home, 'self/我.md'), '旧的自述')
  const text = personaText(ctx, taSession(home), config)
  assert.doesNotMatch(text, /# 我对自己的理解/)
  assert.doesNotMatch(text, /旧的自述/)
})

test('根 USER.md 不再注入', t => {
  const { home, ctx, config } = fixture(t)
  writeFileSync(join(home, 'USER.md'), '旧用户设定')
  const text = personaText(ctx, taSession(home), config)
  assert.doesNotMatch(text, /旧用户设定/)
  assert.doesNotMatch(text, /待确认迁移/)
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
