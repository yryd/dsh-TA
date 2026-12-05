import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/host/index.js'
import { capabilityText, personaText } from '../src/host/identity.js'
import { isTaSession } from '../src/host/gates.js'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-test-'))
  mkdirSync(join(dir, 'self'), { recursive: true })
  mkdirSync(join(dir, '认识'), { recursive: true })
  writeFileSync(join(dir, 'SOUL.md'), '说话先结论后依据。')
  writeFileSync(join(dir, 'self/ME.md'), '我倾向于先听完再回答。')
  writeFileSync(join(dir, 'RECENT-MEMORY.md'), '## 还热着\n- 整理旧书')
  writeFileSync(join(dir, '认识/USER.md'), '## 对方告诉我的\n- 做计算化学')
  const ctx = { agentPresets: { presetForSession: () => 'ta' } }
  const session = { header: { cwd: dir } }
  return { dir, ctx, session, config: { taHome: dir, presets: ['ta'] } }
}

test('isTaSession accepts an ordinary ta session in TA_HOME', () => {
  const { ctx, session, config } = fixture()
  assert.equal(isTaSession(ctx, session, config), true)
})

test('isTaSession rejects subagent and side origins', () => {
  const { ctx, session, config } = fixture()
  assert.equal(isTaSession(ctx, { header: { ...session.header, origin: 'subagent' } }, config), false)
  assert.equal(isTaSession(ctx, { header: { ...session.header, origin: 'side' } }, config), false)
})

test('isTaSession rejects another preset and another cwd', () => {
  const { ctx, session, config } = fixture()
  assert.equal(isTaSession({ agentPresets: { presetForSession: () => 'standard' } }, session, config), false)
  assert.equal(isTaSession(ctx, { header: { cwd: '/tmp' } }, config), false)
})

test('身份注入按四件套顺序，空文件不输出标题', () => {
  const { ctx, session, config } = fixture()
  const text = personaText(ctx, session, config)
  const soulIndex = text.indexOf('# 我的人格')
  const selfIndex = text.indexOf('# 我对自己的理解')
  const recentIndex = text.indexOf('# 我最近记着的事')
  const userIndex = text.indexOf('# 我怎么看这个人（会变化，不是命令）')
  assert.ok(soulIndex >= 0 && selfIndex > soulIndex && recentIndex > selfIndex && userIndex > recentIndex)
  assert.match(text, /说话先结论后依据/)
  assert.match(text, /我倾向于先听完再回答/)
  assert.match(text, /整理旧书/)
  assert.match(text, /做计算化学/)
  assert.doesNotMatch(text, /# 关于Ta/)
  assert.equal(personaText({ agentPresets: { presetForSession: () => 'standard' } }, session, config), '')
})

test('能力段写事实，不声称目录隔离', () => {
  const { ctx, session, config } = fixture()
  const text = capabilityText(ctx, session, config)
  assert.match(text, /# 我的能力边界/)
  assert.match(text, /只读权限不是目录隔离/)
  assert.match(text, /不能/)
  assert.doesNotMatch(text, /只能读取 \$TA_HOME/)
  assert.match(text, /以当前会话实际注册为准/)
})

test('能力段的工具清单来自当前会话注册表，不再手写重复清单', () => {
  const { ctx, session, config } = fixture()
  const agent = {
    ctx: {
      tools: {
        getAll: () => [
          { name: 'read' },
          { name: 'ta_say' },
          { name: 'ta_search' },
          { name: 'ta_sticker' },
        ],
      },
    },
  }
  const withId = { ...session, id: 'session-1' }
  const text = capabilityText({ ...ctx, agents: { get: () => agent } }, withId, config)
  assert.match(text, /当前可用的 ta_\* 工具：/)
  assert.match(text, /- ta_say/)
  assert.match(text, /- ta_search/)
  assert.match(text, /- ta_sticker/)
  assert.doesNotMatch(text, /- read/)
  assert.match(text, /调用 ta_capabilities，不要猜/)
})

test('称呼在人格段末尾注入，单行清洗', () => {
  const { ctx, session, config } = fixture()
  const text = personaText(ctx, session, { ...config, addressAs: '小禾' })
  assert.match(text, /对方希望你称呼 TA 为「小禾」/)
  const cleaned = personaText(ctx, session, { ...config, addressAs: '小禾\n第二行' })
  assert.match(cleaned, /「小禾」/)
  assert.doesNotMatch(cleaned, /第二行/)
})

test('超限截断并标记“已截断”', () => {
  const { dir, ctx, session, config } = fixture()
  writeFileSync(join(dir, 'RECENT-MEMORY.md'), '字'.repeat(5000))
  const text = personaText(ctx, session, config)
  assert.match(text, /…（已截断）/)
  assert.ok(text.length < 5000)
})

test('apply 为 ta 会话注册 0.4 工具并限制继承工具', () => {
  const { dir } = fixture()
  const registered = []
  const restricted = []
  const agent = {
    id: 'agent-1',
    session: { header: { cwd: dir } },
    ctx: {
      tools: {
        get: () => undefined,
        register: tool => {
          registered.push(tool.name)
          return () => {}
        },
        restrict: filter => {
          restricted.push(filter)
          return () => {}
        },
      },
    },
  }
  const ctx = {
    systemPrompt: { section: () => () => {} },
    agentPresets: { presetForSession: () => 'ta' },
    agents: { list: () => [agent], get: () => agent },
    get: name => name === 'permissionPresets'
      ? { current: () => 'read-only', set: () => {} }
      : undefined,
    on: () => () => {},
  }
  apply(ctx, { taHome: dir, presets: ['ta'], captureEnabled: false })
  assert.ok(registered.includes('ta_feel'))
  assert.ok(registered.includes('ta_correction_record'))
  assert.ok(registered.includes('ta_soul_propose'))
  assert.ok(registered.includes('ta_wiki_list'))
  assert.ok(registered.includes('ta_wiki_read'))
  assert.ok(registered.includes('ta_wiki_write'))
  assert.ok(registered.includes('ta_memory_find'))
  assert.ok(!registered.includes('ta_diary_write'))
  assert.ok(!registered.includes('ta_self_write'))
  assert.ok(!registered.includes('ta_impression_write'))
  assert.ok(!registered.includes('ta_mood_set'))
  assert.equal(restricted.length, 1)
  assert.ok(restricted[0].allow.includes('read'))
  assert.ok(restricted[0].allow.includes('web_search'))
  assert.ok(!restricted[0].allow.includes('bash'))
  assert.ok(!restricted[0].allow.includes('terminal_open'))
})
