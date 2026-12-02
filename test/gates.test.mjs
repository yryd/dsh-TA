import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, identityText, isTaSession } from '../index.js'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-test-'))
  writeFileSync(join(dir, 'SOUL.md'), '说话先结论后依据。')
  writeFileSync(join(dir, 'USER.md'), '做计算化学。')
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

test('identityText reads SOUL and USER only for Ta', () => {
  const { ctx, session, config } = fixture()
  const text = identityText(ctx, session, config)
  assert.match(text, /你是谁/)
  assert.match(text, /说话先结论后依据/)
  assert.match(text, /关于Ta/)
  assert.match(text, /做计算化学/)
  assert.match(text, /能力边界/)
  assert.match(text, /没有 shell/)
  assert.equal(identityText({ agentPresets: { presetForSession: () => 'standard' } }, session, config), '')
})

test('apply restricts inherited tools and registers ta_* for an existing agent', () => {
  const { dir } = fixture()
  const registered = []
  const restricted = []
  const agent = {
    id: 'agent-1',
    session: { header: { cwd: dir } },
    ctx: {
      tools: {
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
  assert.deepEqual(registered.sort(), ['ta_capabilities', 'ta_diary_read', 'ta_memory_find', 'ta_memory_read', 'ta_note_add', 'ta_outing_finish', 'ta_outing_start', 'ta_read_session', 'ta_recent', 'ta_say', 'ta_search', 'ta_visit'])
  assert.equal(restricted.length, 1)
  assert.ok(restricted[0].allow.includes('read'))
  assert.ok(restricted[0].allow.includes('web_search'))
  assert.ok(!restricted[0].allow.includes('bash'))
  assert.ok(!restricted[0].allow.includes('terminal_open'))
})

test('apply gives only ta-review the controlled write tools', () => {
  const { dir } = fixture()
  const registered = []
  const restricted = []
  const agent = {
    id: 'review-1',
    session: { header: { cwd: dir } },
    ctx: {
      tools: {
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
    agentPresets: { presetForSession: () => 'ta-review' },
    agents: { list: () => [agent], get: () => agent },
    get: name => name === 'permissionPresets'
      ? { current: () => 'read-only', set: () => {} }
      : undefined,
    on: () => () => {},
  }
  apply(ctx, { taHome: dir, presets: ['ta', 'ta-review'], captureEnabled: false })
  assert.ok(registered.includes('ta_diary_write'))
  assert.ok(registered.includes('ta_self_write'))
  assert.ok(registered.includes('ta_wiki_write'))
  assert.ok(registered.includes('ta_impression_write'))
  assert.ok(registered.includes('ta_search'))
  assert.ok(!registered.includes('bash'))
  assert.deepEqual(restricted[0].allow, ['read', 'read_image', 'glob', 'grep'])
})
