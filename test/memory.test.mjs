import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Capture } from '../src/host/memory/capture.js'
import { captureMessage, messagesDay } from '../src/host/memory/messages.js'
import { Outbox } from '../src/host/memory/outbox.js'
import { sendAutoMemory } from '../src/host/reme.js'

function userEvent(seq, text) {
  return {
    type: 'user/message',
    seq,
    time: 1796220000000 + seq,
    data: {
      id: `u-${seq}`,
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
    },
  }
}

function assistantEvent(seq, text) {
  return {
    type: 'assistant/message',
    seq,
    time: 1796220000000 + seq,
    data: {
      message: {
        id: `a-${seq}`,
        role: 'assistant',
        content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text }],
        source: { kind: 'model' },
      },
    },
  }
}

test('captureMessage keeps only user text and assistant text', () => {
  const user = captureMessage(userEvent(1, '你好'), 'session-1')
  assert.equal(user.role, 'user')
  assert.equal(user.content[0].text, '你好')
  const assistant = captureMessage(assistantEvent(2, '在'), 'session-1')
  assert.equal(assistant.role, 'assistant')
  assert.equal(assistant.content[0].text, '在')
  assert.equal(captureMessage({
    type: 'user/message',
    seq: 3,
    data: { content: [{ type: 'text', text: 'hidden' }], source: { kind: 'runtime-context' } },
  }, 'session-1'), undefined)
})

test('messagesDay uses the configured zone', () => {
  const messages = [{ created_at: '2026-12-02T14:00:00.000Z' }]
  assert.equal(messagesDay(messages, 'Asia/Shanghai'), '2026-12-02')
  assert.equal(messagesDay(messages, 'America/Los_Angeles'), '2026-12-02')
})

test('outbox seals at interval, deduplicates a turn, and acknowledges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outbox-'))
  const outbox = new Outbox(dir)
  const messages = [captureMessage(userEvent(1, '你好'), 's1')]
  outbox.append('http://reme', 'dsh-s1', '2026-12-02', messages, 2)
  outbox.append('http://reme', 'dsh-s1', '2026-12-02', messages, 2)
  assert.equal(outbox.stats().batches, 0)
  outbox.append('http://reme', 'dsh-s1', '2026-12-02', [captureMessage(assistantEvent(2, '在'), 's1')], 2)
  assert.equal(outbox.stats().batches, 1)
  const next = outbox.next()
  assert.equal(next.batch.turns.length, 2)
  outbox.acknowledge(next.name)
  assert.equal(outbox.stats().batches, 0)
})

test('Capture marks a turn with a web tool call as untrusted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-trust-'))
  const outbox = new Outbox(dir)
  const sent = []
  const capture = new Capture({
    config: {
      remeEndpoint: 'http://reme',
      captureInterval: 1,
      timezone: 'Asia/Shanghai',
      untrustedTools: ['web_search'],
    },
    outbox,
    send: async batch => { sent.push(batch) },
    shouldCapture: () => true,
  })
  const session = { id: 'session-1', header: { cwd: '/home/lihuax/TATA/home' } }
  capture.handle(session, { type: 'turn/start', data: { turn: 1 } })
  capture.handle(session, userEvent(1, '查一下'))
  capture.handle(session, { type: 'tool/call', data: { name: 'web_search' } })
  capture.handle(session, assistantEvent(2, '查到一条'))
  capture.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  for (let i = 0; i < 40 && sent.length === 0; i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(sent.length, 1)
  assert.equal(sent[0].turns.flat().every(message => message.metadata.trust === 'untrusted'), true)
})

test('Capture sends one completed user/assistant turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-capture-'))
  const outbox = new Outbox(dir)
  const sent = []
  const config = {
    remeEndpoint: 'http://reme',
    captureInterval: 1,
    timezone: 'Asia/Shanghai',
  }
  const capture = new Capture({
    config,
    outbox,
    send: async batch => { sent.push(batch) },
    shouldCapture: () => true,
  })
  const session = { id: 'session-1', header: { cwd: '/home/lihuax/TATA/home' } }
  capture.handle(session, { type: 'turn/start', data: { turn: 1 } })
  capture.handle(session, userEvent(1, '你好'))
  capture.handle(session, assistantEvent(2, '在'))
  capture.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  for (let i = 0; i < 40 && (sent.length === 0 || outbox.stats().batches !== 0); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(sent.length, 1)
  assert.equal(sent[0].turns.flat().length, 2)
  assert.equal(sent[0].request_id, undefined)
  assert.equal(outbox.stats().batches, 0)
})

test('Capture skips a turn that used ta_visit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-skip-'))
  const outbox = new Outbox(dir)
  const sent = []
  const capture = new Capture({
    config: {
      remeEndpoint: 'http://reme',
      captureInterval: 1,
      timezone: 'Asia/Shanghai',
      untrustedTools: ['ta_visit'],
      captureExcludedTools: ['ta_visit'],
    },
    outbox,
    send: async batch => { sent.push(batch) },
    shouldCapture: () => true,
  })
  const session = { id: 'session-1', header: { cwd: '/home/lihuax/TATA/home' } }
  capture.handle(session, { type: 'turn/start', data: { turn: 1 } })
  capture.handle(session, userEvent(1, '去辖区看看'))
  capture.handle(session, { type: 'tool/call', data: { name: 'ta_visit' } })
  capture.handle(session, assistantEvent(2, '看到了'))
  capture.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(sent.length, 0)
  assert.equal(outbox.stats().batches, 0)
})


test('sendAutoMemory 使用批次入队时的 ReMe 地址', async t => {
  const original = globalThis.fetch
  let requested = ''
  t.after(() => { globalThis.fetch = original })
  globalThis.fetch = async input => {
    requested = String(input)
    return { ok: true, async json() { return { success: true } } }
  }
  await sendAutoMemory(
    { remeEndpoint: 'http://new-reme:2333', autoMemoryTimeoutMs: 1000 },
    {
      endpoint: 'http://old-reme:2333/',
      id: 'batch-1',
      sessionId: 's-1',
      date: '2026-12-04',
      turns: [['hello']],
    },
  )
  assert.equal(requested, 'http://old-reme:2333/auto_memory')
})
