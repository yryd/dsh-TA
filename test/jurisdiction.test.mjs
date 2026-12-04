import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { visitJurisdiction } from '../src/host/jurisdiction.js'

test('jurisdiction only reads inside configured roots', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-jurisdiction-'))
  const outside = mkdtempSync(join(tmpdir(), 'dsh-ta-outside-'))
  mkdirSync(join(root, 'project'))
  writeFileSync(join(root, 'project', 'notes.md'), 'hello jurisdiction')
  writeFileSync(join(outside, 'secret.txt'), 'must not read')
  const config = { jurisdictions: [root] }
  assert.match(visitJurisdiction(config, { path: 'project/notes.md' }), /hello jurisdiction/)
  assert.match(visitJurisdiction(config, { path: 'project' }), /notes\.md/)
  assert.throws(() => visitJurisdiction(config, { path: join(outside, 'secret.txt') }), /outside jurisdiction/)
})
