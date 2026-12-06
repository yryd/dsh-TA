import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { emptyConsumption, markConsumed } from '../src/host/maintenance/consumption.js'
import {
  collectAllMaterials, collectAppraisalMaterials, collectChatMaterials, collectCorrectionMaterials,
  collectNoteMaterials, collectOutingMaterials, formatMaterialsForPrompt, trimMaterialsToBudget,
} from '../src/host/maintenance/collect.js'

const TA_HOME = '/tmp/fake-ta-home'
const RUN_DATE = '2026-12-04'
const WINDOW_START = Date.UTC(2026, 11, 3, 16, 0, 0) // 2026-12-04 00:00 +08:00

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-collect-'))
  const config = normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' })
  for (const dir of ['diary', 'outings', 'notes', 'state', '认识']) {
    mkdirSync(join(home, dir), { recursive: true })
  }
  return { home, config }
}

function messageEvent(seq, time, role, text, sourceKind = role === 'user' ? 'user' : 'model') {
  if (role === 'user') {
    return {
      sessionId: 's1',
      seq,
      type: 'user/message',
      time,
      data: { role: 'user', id: `user-${seq}`, source: { kind: sourceKind }, content: [{ type: 'text', text }] },
    }
  }
  return {
    sessionId: 's1',
    seq,
    type: 'assistant/message',
    time,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        id: `assistant-${seq}`,
        source: { kind: 'model', model: 'deepseek-flash' },
        content: [{ type: 'text', text }],
      },
    },
  }
}

function fakeQuery({ sessions, eventsBySession }) {
  return {
    async filterSessions() {
      return sessions.map(header => ({ header, live: false, persisted: true }))
    },
    async listEvents(sessionId) {
      return (eventsBySession[sessionId] ?? []).map(event => ({
        sessionId, seq: event.seq, type: event.type, time: event.time, surface: 'model-context',
      }))
    },
    async readEvent({ sessionId, seq }) {
      const target = (eventsBySession[sessionId] ?? []).find(event => event.seq === seq)
      return { session: { id: sessionId }, target, events: [target], startSeq: seq, endSeq: seq }
    },
  }
}

test('聊天素材按会话×本地日切片，并推进游标', async () => {
  const { config } = fixture()
  const t0 = Date.UTC(2026, 11, 4, 1, 0, 0)
  const events = [
    messageEvent(1, t0, 'user', '今天想整理旧书'),
    messageEvent(2, t0 + 60_000, 'assistant', '好啊，先从哪一排开始？'),
  ]
  const query = fakeQuery({
    sessions: [{ id: 's1', cwd: config.taHome, agentPreset: 'ta' }],
    eventsBySession: { s1: events },
  })
  const result = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(), runDate: RUN_DATE,
  })
  assert.equal(result.materials.length, 1)
  assert.equal(result.materials[0].id, 'chat:s1:2026-12-04')
  assert.equal(result.materials[0].chars > 0, true)
  assert.match(result.materials[0].text, /对方：今天想整理旧书/)
  assert.match(result.materials[0].text, /我：好啊/)
  assert.equal(result.cursors.sessions.s1.lastSeq, 2)
})

test('readEvent 失败时不推进游标到失败位置之后', async () => {
  const { config } = fixture()
  const t0 = Date.UTC(2026, 11, 4, 1, 0, 0)
  const events = [
    messageEvent(1, t0, 'user', '第一条'),
    messageEvent(2, t0 + 60_000, 'assistant', '第二条'),
    messageEvent(3, t0 + 120_000, 'user', '第三条'),
  ]
  const query = fakeQuery({
    sessions: [{ id: 's1', cwd: config.taHome, agentPreset: 'ta' }],
    eventsBySession: { s1: events },
  })
  const readEvent = query.readEvent.bind(query)
  query.readEvent = async ({ sessionId, seq }) => {
    if (seq === 2) throw new Error('temporary read failure')
    return readEvent({ sessionId, seq })
  }
  const result = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(), runDate: RUN_DATE,
  })
  assert.equal(result.cursors.sessions.s1.lastSeq, 1)
  assert.ok(result.warnings.some(line => line.includes('#2')))
})

test('已消费素材仍进候选，但带 consumedFor', async () => {
  const { config } = fixture()
  const events = [messageEvent(1, Date.UTC(2026, 11, 4, 1, 0, 0), 'user', '记住我喜欢青绿色')]
  const query = fakeQuery({
    sessions: [{ id: 's1', cwd: config.taHome, agentPreset: 'ta' }],
    eventsBySession: { s1: events },
  })
  const consumption = emptyConsumption()
  markConsumed(consumption, 'chat:s1:2026-12-04', 'diary/2026-12-04.md', { runId: 'run-x' })
  const result = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption, runDate: RUN_DATE,
  })
  assert.deepEqual(result.materials[0].consumedFor, ['diary/2026-12-04.md'])
})

test('游标之后没有新消息就不再产出素材', async () => {
  const { config } = fixture()
  const events = [messageEvent(1, Date.UTC(2026, 11, 4, 1, 0, 0), 'user', '早')]
  const query = fakeQuery({
    sessions: [{ id: 's1', cwd: config.taHome, agentPreset: 'ta' }],
    eventsBySession: { s1: events },
  })
  const first = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(), runDate: RUN_DATE,
  })
  const second = await collectChatMaterials({
    config, query, cursors: first.cursors, consumption: emptyConsumption(), runDate: RUN_DATE,
  })
  assert.equal(second.materials.length, 0)
  assert.equal(second.cursors.sessions.s1.lastSeq, 1)
})

test('过滤 origin、非 ta 预设、内部会话与 reduced 模式下的 IM 会话', async () => {
  const { config } = fixture()
  const dir = config.taHome
  writeFileSync(join(dir, 'state/internal-sessions.json'), JSON.stringify({ sInternal: 'heartbeat' }))
  const events = [messageEvent(1, Date.UTC(2026, 11, 4, 1, 0, 0), 'user', 'hi')]
  const sessions = [
    { id: 'ok', cwd: config.taHome, agentPreset: 'ta' },
    { id: 'sub', cwd: config.taHome, agentPreset: 'ta', origin: 'subagent' },
    { id: 'other', cwd: config.taHome, agentPreset: 'code' },
    { id: 'sInternal', cwd: config.taHome, agentPreset: 'ta' },
    { id: 'dsh-im-session-1', cwd: config.taHome, agentPreset: 'ta' },
  ]
  const query = fakeQuery({
    sessions,
    eventsBySession: Object.fromEntries(sessions.map(header => [header.id, events.map(event => ({ ...event, sessionId: header.id }))])),
  })
  const owner = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(),
    runDate: RUN_DATE, imMode: 'owner',
  })
  assert.deepEqual(owner.materials.map(material => material.sessionId).sort(), ['dsh-im-session-1', 'ok'])
  const reduced = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(),
    runDate: RUN_DATE, imMode: 'reduced',
  })
  assert.deepEqual(reduced.materials.map(material => material.sessionId), ['ok'])
})

test('runtime-context 注入消息不会被当成用户消息', async () => {
  const { config } = fixture()
  const events = [
    messageEvent(1, Date.UTC(2026, 11, 4, 1, 0, 0), 'user', '<system-reminder>', 'runtime-context'),
    messageEvent(2, Date.UTC(2026, 11, 4, 1, 1, 0), 'user', '真的问题'),
  ]
  const query = fakeQuery({
    sessions: [{ id: 's1', cwd: config.taHome, agentPreset: 'ta' }],
    eventsBySession: { s1: events },
  })
  const result = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(), runDate: RUN_DATE,
  })
  assert.doesNotMatch(result.materials[0].text, /system-reminder/)
  assert.match(result.materials[0].text, /真的问题/)
})

test('单个会话×天的素材超过 4000 字时从旧到新截断', async () => {
  const { config } = fixture()
  const base = Date.UTC(2026, 11, 4, 1, 0, 0)
  const events = []
  for (let index = 0; index < 200; index += 1) {
    events.push(messageEvent(index + 1, base + index * 60_000, 'user', `第${index}条：${'内容'.repeat(40)}`))
  }
  const query = fakeQuery({
    sessions: [{ id: 's1', cwd: config.taHome, agentPreset: 'ta' }],
    eventsBySession: { s1: events },
  })
  const result = await collectChatMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(), runDate: RUN_DATE,
  })
  assert.equal(result.materials[0].truncated, true)
  assert.ok(result.materials[0].chars <= 4000)
  assert.match(result.materials[0].text, /第199条/)
  assert.doesNotMatch(result.materials[0].text, /第0条/)
})

test('文件素材：出门、笔记、纠正、情绪', () => {
  const { home, config } = fixture()
  writeFileSync(join(home, 'outings/2026-12-04-park.md'), [
    '---', 'id: outing-1', 'date: 2026-12-04', 'destination: park', 'untrusted: true', '---',
    '# 出门：公园', '看到一只猫。',
  ].join('\n'))
  writeFileSync(join(home, 'outings/2026-12-01-old.md'), '---\ndate: 2026-12-01\n---\n旧的\n')
  writeFileSync(join(home, 'notes/note.md'), Array.from({ length: 100 }, (_, index) => `note-${index}`).join('\n'))
  writeFileSync(join(home, 'state/pending-corrections.json'), JSON.stringify({
    version: 1,
    items: [
      { id: 'correction:1', text: '对方更喜欢短句', kind: 'preference', integrated: false },
      { id: 'correction:2', text: '已经整合过的', kind: 'fact', integrated: true },
    ],
  }))
  writeFileSync(join(home, 'state/appraisals.jsonl'), [
    JSON.stringify({ id: 'appraisal:1', at: '2026-12-04T10:00:00+08:00', event: '旧书店关门', why: '我一直惦记', label: '低落', valence: -0.4 }),
    JSON.stringify({ id: 'appraisal:2', at: '2026-12-01T10:00:00+08:00', event: '更早的事', why: '旧的' }),
  ].join('\n'))

  const consumption = emptyConsumption()
  markConsumed(consumption, 'outing:outing-1', 'diary/2026-12-04.md')
  const outings = collectOutingMaterials(config, { runDate: RUN_DATE, consumption })
  assert.equal(outings.length, 1)
  assert.equal(outings[0].id, 'outing:outing-1')
  assert.equal(outings[0].untrusted, true)
  assert.deepEqual(outings[0].consumedFor, ['diary/2026-12-04.md'])

  const initialNotes = collectNoteMaterials(config)
  markConsumed(consumption, initialNotes[0].id, 'RECENT-MEMORY.md')
  const notes = collectNoteMaterials(config, { consumption })
  assert.equal(notes.length, 1)
  assert.match(notes[0].text, /note-99/)
  assert.doesNotMatch(notes[0].text, /note-0\n/)
  assert.deepEqual(notes[0].consumedFor, ['RECENT-MEMORY.md'])

  const corrections = collectCorrectionMaterials(config)
  assert.deepEqual(corrections.map(item => item.id), ['correction:1'])

  const appraisals = collectAppraisalMaterials(config, { runDate: RUN_DATE })
  assert.deepEqual(appraisals.map(item => item.id), ['appraisal:1'])
})

test('总预算裁剪优先保留非聊天素材，聊天从新到旧', () => {
  const materials = [
    { id: 'note', kind: 'note', chars: 100, text: 'note' },
    { id: 'chat:new', kind: 'chat', chars: 400, text: 'new' },
    { id: 'chat:old', kind: 'chat', chars: 400, text: 'old' },
  ]
  const result = trimMaterialsToBudget(materials, { limit: 500 })
  assert.deepEqual(result.materials.map(item => item.id), ['note', 'chat:new'])
  assert.deepEqual(result.dropped, ['chat:old'])
})

test('素材提示词标明已消费与不可信', () => {
  const text = formatMaterialsForPrompt([
    { id: 'outing:1', kind: 'outing', chars: 10, text: '看到猫', untrusted: true, consumedFor: [] },
    { id: 'chat:s:2026-12-04', kind: 'chat', chars: 5, text: 'hi', consumedFor: ['diary/2026-12-04.md'] },
  ])
  assert.match(text, /不可信，只作材料/)
  assert.match(text, /已用于 diary\/2026-12-04\.md/)
})

test('collectAllMaterials 组合日常素材', async () => {
  const { home, config } = fixture()
  writeFileSync(join(home, 'notes/note.md'), '一条笔记\n')
  const query = fakeQuery({ sessions: [], eventsBySession: {} })
  const result = await collectAllMaterials({
    config, query, cursors: { version: 1, sessions: {} }, consumption: emptyConsumption(),
    runDate: RUN_DATE,
  })
  assert.deepEqual(result.materials.map(material => material.kind), ['note'])
  assert.deepEqual(result.warnings, [])
})
