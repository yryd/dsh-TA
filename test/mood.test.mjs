import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { moodLine, readMood, setMood } from '../index.js'

test('mood defaults, updates, and renders without numeric internals', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-mood-'))
  const config = { taHome: dir }
  const initial = readMood(config)
  assert.equal(initial.mood, '平静')
  setMood(config, { mood: '专注', energy: 0.8, attention: 0.9 })
  const stored = JSON.parse(readFileSync(join(dir, 'state', 'mood.json'), 'utf8'))
  assert.equal(stored.mood, '专注')
  const line = moodLine(config)
  assert.match(line, /专注/)
  assert.ok(line.length <= 200)
  assert.ok(!/\d/.test(line))
})
