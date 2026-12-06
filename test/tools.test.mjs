import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { readPlan, setTodayKeyword } from '../src/host/outing/index.js'
import { syncAgent } from '../src/host/tools/index.js'

let agentCounter = 0

function fixture(t, { query } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  for (const dir of ['self', '认识', 'notes', 'state', 'diary', 'outings']) {
    mkdirSync(join(home, dir), { recursive: true })
  }
  writeFileSync(join(home, 'SOUL.md'), '人格文本')
  const config = normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' })
  const tools = new Map()
  const agent = {
    id: `agent-${++agentCounter}`,
    session: { id: 'session-1', header: { cwd: home } },
    ctx: {
      tools: {
        get: name => tools.get(name),
        register: definition => {
          tools.set(definition.name, definition)
          return () => tools.delete(definition.name)
        },
        restrict: () => () => {},
      },
    },
  }
  const ctx = {
    agentPresets: { presetForSession: () => 'ta' },
    get(name) {
      if (name === 'permissionPresets') return { current: () => 'read-only', set: () => {} }
      if (name === 'sessionQuery') return query
      return undefined
    },
  }
  syncAgent(ctx, agent, config)
  return { root, home, config, tools, agent }
}

async function run(tools, name, args, exec = {}) {
  const tool = tools.get(name)
  assert.ok(tool, `${name} 应已注册`)
  return tool.execute(args, { agent: exec.agent, rootCallId: exec.rootCallId, callId: exec.callId, signal: new AbortController().signal })
}

test('0.4 工具清单包含新工具，不包含写核心文件的旧工具', t => {
  const { tools } = fixture(t)
  const names = [...tools.keys()].sort()
  for (const name of ['ta_feel', 'ta_correction_record', 'ta_soul_propose', 'ta_wiki_list', 'ta_wiki_read', 'ta_wiki_write']) {
    assert.ok(names.includes(name), `缺少 ${name}`)
  }
  for (const name of ['ta_diary_write', 'ta_self_write', 'ta_impression_write', 'ta_mood_set', 'ta_recent_write']) {
    assert.ok(!names.includes(name), `不应再注册 ${name}`)
  }
})

test('ta_wiki_write 拒绝 认识/USER.md，并允许写主题页', async t => {
  const { home, tools } = fixture(t)
  await assert.rejects(
    run(tools, 'ta_wiki_write', { path: '认识/USER.md', content: 'x' }),
    /认识\/USER\.md/,
  )
  const result = await run(tools, 'ta_wiki_write', { path: '认识/计算化学.md', content: '# 计算化学\n- 密度泛函' })
  assert.equal(result, '认识/计算化学.md')
  assert.match(readFileSync(join(home, '认识/计算化学.md'), 'utf8'), /密度泛函/)
})

test('ta_wiki_list 排除 USER.md，ta_wiki_read 读取主题页', async t => {
  const { home, tools } = fixture(t)
  writeFileSync(join(home, '认识/USER.md'), '用户')
  writeFileSync(join(home, '认识/剑道.md'), '剑道笔记')
  const list = await run(tools, 'ta_wiki_list', {})
  assert.match(list, /认识\/剑道\.md/)
  assert.doesNotMatch(list, /USER\.md/)
  assert.match(await run(tools, 'ta_wiki_read', { path: '认识/剑道.md' }), /剑道笔记/)
})

test('ta_correction_record 写入 pending 并对重复纠正去重', async t => {
  const { home, tools } = toolsFixture(t)
  await run(tools, 'ta_correction_record', { text: '我不喝咖啡', kind: 'preference' })
  await run(tools, 'ta_correction_record', { text: '我不喝咖啡', kind: 'preference' })
  const ledger = JSON.parse(readFileSync(join(home, 'state/pending-corrections.json'), 'utf8'))
  assert.equal(ledger.items.length, 1)
  assert.equal(ledger.items[0].kind, 'preference')
})

test('ta_soul_propose 只写队列，带 baseRevision 与 pending 状态', async t => {
  const { home, tools } = fixture(t)
  await run(tools, 'ta_soul_propose', { text: '遇到不确定的事先说不知道', reason: '减少编造' })
  const lines = readFileSync(join(home, 'state/soul-proposals.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const proposal = JSON.parse(lines[0])
  assert.equal(proposal.status, 'pending')
  assert.match(proposal.baseRevision, /^sha256:[0-9a-f]{64}$/)
  assert.equal(proposal.reason, '减少编造')
  // 队列写入不修改 SOUL。
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '人格文本')
})

test('ta_feel 写 appraisal 与 mood，并带会话来源', async t => {
  const { home, tools } = fixture(t)
  await run(tools, 'ta_feel', {
    event: '旧书店要关门', why: '我一直惦记那家店', valence: -0.4, label: '低落',
  }, { agent: { session: { id: 'session-1' } }, rootCallId: 'turn-3' })
  const appraisal = JSON.parse(readFileSync(join(home, 'state/appraisals.jsonl'), 'utf8').trim())
  assert.equal(appraisal.event, '旧书店要关门')
  assert.deepEqual(appraisal.sources, ['chat:session-1:turn-3'])
  const mood = JSON.parse(readFileSync(join(home, 'state/mood.json'), 'utf8'))
  assert.equal(mood.current.label, '低落')
})

test('ta_outing_finish 写 id 与 session_id frontmatter', async t => {
  const { home, tools } = fixture(t)
  await run(tools, 'ta_outing_start', { keyword: '公园', mode: 'explore', source: 'given' })
  const relative = await run(tools, 'ta_outing_finish', {
    seen: '看到一只猫', judgment: '想多待一会儿',
  }, { agent: { session: { id: 'session-1' } } })
  const text = readFileSync(join(home, relative), 'utf8')
  assert.match(text, /^id: outing:/m)
  assert.match(text, /^session_id: session-1$/m)
  assert.match(text, /^untrusted: true$/m)
})

test('ta_outing_start 成功后消费下一次出门关键词', async t => {
  const { config, tools } = fixture(t)
  setTodayKeyword(config, '工具一次性关键词')
  const message = await run(tools, 'ta_outing_start', {
    keyword: '工具一次性关键词', mode: 'explore', source: 'given',
  })
  assert.match(message, /出门开始/)
  assert.equal(readPlan(config).keyword, null)
})

function toolsFixture(t) {
  return fixture(t)
}

test('ta_memory_find 通过 sessionQuery 找原话', async t => {
  const query = {
    async filterSessions() {
      return [{ header: { id: 's1', cwd: '/tmp/whatever', agentPreset: 'ta' } }]
    },
    async readSession() {
      return {
        events: [
          { seq: 1, type: 'user/message', time: Date.now(), data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '我喜欢青绿色' }] } },
        ],
      }
    },
  }
  const { tools, home } = fixture(t, { query })
  // 用真实 taHome 替换 fake cwd，保证过滤通过。
  query.filterSessions = async () => [{ header: { id: 's1', cwd: home, agentPreset: 'ta' } }]
  const text = await run(tools, 'ta_memory_find', { query: '青绿色' })
  assert.match(text, /我喜欢青绿色/)
})
