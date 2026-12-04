import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  appendAppraisal, appraisalCountForDay, moodLine, readMood, recordFeel, setMood, writeMood,
} from '../index.js'

const HOUR = 3_600_000

function home() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-mood-'))
  mkdirSync(join(dir, 'state'), { recursive: true })
  return dir
}

test('默认情绪是平静/0/0.6/0.6，并按 v2 schema 写入', () => {
  const config = { taHome: home(), timezone: 'Asia/Shanghai' }
  const initial = readMood(config)
  assert.equal(initial.label, '平静')
  assert.equal(initial.valence, 0)
  assert.equal(initial.energy, 0.6)
  assert.equal(initial.attention, 0.6)
  setMood(config, { label: '专注', energy: 0.8, attention: 0.9 })
  const stored = JSON.parse(readFileSync(join(config.taHome, 'state/mood.json'), 'utf8'))
  assert.equal(stored.current.label, '专注')
  assert.equal(stored.baseline.label, '平静')
  const line = moodLine(config)
  assert.match(line, /专注/)
  assert.ok(line.length <= 200)
  assert.ok(!/\d/.test(line))
})

test('三维衰减：valence 8h、energy 6h、attention 8h', () => {
  const config = { taHome: home(), timezone: 'Asia/Shanghai' }
  const now = Date.parse('2026-12-04T12:00:00+08:00')
  writeMood(config, { label: '低落', valence: -0.8, energy: 0.2, attention: 0.2 }, now)
  const later = readMood(config, now + 8 * HOUR)
  const expected = Math.exp(-1)
  assert.ok(Math.abs(later.valence - (-0.8 * expected)) < 0.02)
  assert.ok(Math.abs(later.energy - (0.6 - 0.4 * Math.exp(-8 / 6))) < 0.02)
  assert.ok(Math.abs(later.attention - (0.6 - 0.4 * expected)) < 0.02)
})

test('label 保留 12 小时，之后按数值生成默认 label', () => {
  const config = { taHome: home(), timezone: 'Asia/Shanghai' }
  const now = Date.parse('2026-12-04T12:00:00+08:00')
  writeMood(config, { label: '低落', valence: -0.8, energy: 0.2, attention: 0.2 }, now)
  assert.equal(readMood(config, now + 10 * HOUR).label, '低落')
  const later = readMood(config, now + 13 * HOUR)
  assert.notEqual(later.label, '低落')
  assert.ok(typeof later.label === 'string' && later.label.length > 0)
})

test('兼容旧 mood.json 格式', () => {
  const dir = home()
  writeFileSync(join(dir, 'state/mood.json'), JSON.stringify({
    mood: '有精神',
    energy: 0.9,
    attention: 0.7,
    baseline: { mood: '平静', energy: 0.6, attention: 0.6 },
    updatedAt: new Date().toISOString(),
  }))
  const mood = readMood({ taHome: dir, timezone: 'Asia/Shanghai' })
  assert.equal(mood.label, '有精神')
  assert.ok(mood.energy > 0.85)
})

test('缺失 updatedAt 按已过 24 小时处理', () => {
  const dir = home()
  writeFileSync(join(dir, 'state/mood.json'), JSON.stringify({
    current: { label: '低落', valence: -0.9, energy: 0.2, attention: 0.2 },
    baseline: { label: '平静', valence: 0, energy: 0.6, attention: 0.6 },
  }))
  const mood = readMood({ taHome: dir, timezone: 'Asia/Shanghai' })
  assert.ok(Math.abs(mood.valence) < 0.05)
  assert.ok(Math.abs(mood.energy - 0.6) < 0.05)
})

test('ta_feel 写入 appraisal 与 current，并带来源', () => {
  const config = { taHome: home(), timezone: 'Asia/Shanghai' }
  const result = recordFeel(config, {
    event: '旧书店要关门', why: '我一直惦记那家店',
    valence: -0.4, energy: 0.3, attention: 0.8, label: '低落',
    sources: ['chat:s1:3'], sessionId: 's1', turn: 3,
  })
  assert.ok(result.intensity > 0.2)
  assert.equal(readMood(config).label, '低落')
  const records = readFileSync(join(config.taHome, 'state/appraisals.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(records.length, 1)
  assert.equal(records[0].provenance, 'explicit')
  assert.deepEqual(records[0].sources, ['chat:s1:3'])
  assert.equal(appraisalCountForDay(config), 1)
})

test('ta_feel 限频：每轮一次、会话三次、全局六次', () => {
  const config = { taHome: home(), timezone: 'Asia/Shanghai' }
  const record = (turn, sessionId = 's1') => recordFeel(config, {
    event: '事件', why: '原因', sessionId, turn,
  })
  record(1)
  assert.throws(() => record(1), /这一轮/)
  assert.throws(() => { record(2); record(3); record(4) }, /这个会话/)
  // 换会话继续到全局上限
  record(1, 's2')
  record(2, 's2')
  record(3, 's2')
  assert.throws(() => record(1, 's3'), /今天记录情绪/)
})

test('appraisal 超过 500 条时保留最近记录', () => {
  const dir = home()
  const config = { taHome: dir, timezone: 'Asia/Shanghai' }
  for (let index = 0; index < 505; index += 1) {
    appendAppraisal(config, { event: `事件${index}`, why: '原因' })
  }
  const lines = readFileSync(join(dir, 'state/appraisals.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 500)
  assert.match(lines.at(-1), /事件504/)
})
