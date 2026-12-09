import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import {
  addSoulProposal, clearSoulProposals, currentSoulRevision, readProposals,
} from '../src/host/records.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-records-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'state'), { recursive: true })
  writeFileSync(join(root, 'SOUL.md'), '# 我是谁\n\n## 我对自己的要求\n- 不编造\n')
  return { root, config: normalizeConfig({ taHome: root, timezone: 'Asia/Shanghai' }) }
}

test('SOUL 建议只入队，带 baseRevision，不写 SOUL', t => {
  const { root, config } = fixture(t)
  const before = readFileSync(join(root, 'SOUL.md'), 'utf8')
  const proposal = addSoulProposal(config, { text: '先问再答', reason: '减少误解' })
  assert.equal(proposal.baseRevision, currentSoulRevision(config))
  assert.equal(readProposals(config).find(item => item.id === proposal.id).status, 'pending')
  assert.equal(readFileSync(join(root, 'SOUL.md'), 'utf8'), before)
})

test('重复的 pending 建议不会重复入队', t => {
  const { config } = fixture(t)
  const first = addSoulProposal(config, { text: '同一句话' })
  const second = addSoulProposal(config, { text: '同一句话' })
  assert.equal(first.id, second.id)
  assert.equal(readProposals(config).length, 1)
})


test('清空建议队列不写 SOUL', t => {
  const { root, config } = fixture(t)
  addSoulProposal(config, { text: '一' })
  addSoulProposal(config, { text: '二' })
  const before = readFileSync(join(root, 'SOUL.md'), 'utf8')
  const result = clearSoulProposals(config)
  assert.equal(result.cleared, 2)
  assert.equal(result.pending, 2)
  assert.deepEqual(readProposals(config), [])
  assert.equal(readFileSync(join(root, 'SOUL.md'), 'utf8'), before)
})
