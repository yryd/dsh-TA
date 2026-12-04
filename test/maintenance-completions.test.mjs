import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendCompletion, latestCompletion } from '../src/host/maintenance/completions.js'

test('completion records keep latest per session and cap the log', () => {
  const config = { taHome: mkdtempSync(join(tmpdir(), 'ta-completion-')) }
  appendCompletion(config, { sessionId: 's1', runId: 'r1', status: 'ok', success: true, runDate: '2026-12-04' })
  appendCompletion(config, { sessionId: 's2', runId: 'r2', status: 'partial', success: false, runDate: '2026-12-04' })
  appendCompletion(config, { sessionId: 's1', runId: 'r3', status: 'failed', success: false, runDate: '2026-12-05' })
  assert.equal(latestCompletion(config, 's1').runId, 'r3')
  assert.equal(latestCompletion(config, 's1').success, false)
  assert.equal(latestCompletion(config, 's2').runId, 'r2')
  assert.equal(latestCompletion(config, 'missing'), null)
})
