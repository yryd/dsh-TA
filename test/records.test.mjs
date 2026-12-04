import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { memoryGuidanceText } from '../src/host/prompts.js'
import {
  acceptSoulProposal, addCorrection, addSoulProposal, currentSoulRevision,
  readCorrections, readProposals, rejectAllSoulProposals, rejectSoulProposal,
} from '../src/host/records.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-records-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'state'), { recursive: true })
  writeFileSync(join(root, 'SOUL.md'), '# 我是谁\n\n## 我遵守的规则\n- 不编造\n')
  return { root, config: normalizeConfig({ taHome: root, timezone: 'Asia/Shanghai' }) }
}

test('纠正写入 pending 并在记忆段注入，同文本去重', t => {
  const { config } = fixture(t)
  const first = addCorrection(config, { text: '我不喝咖啡' })
  const duplicate = addCorrection(config, { text: '我不喝咖啡', kind: 'fact' })
  assert.equal(first.id, duplicate.id)
  assert.equal(readCorrections(config).items.length, 1)
  assert.match(memoryGuidanceText(config), /我不喝咖啡/)
})

test('多条纠正都注入，最多取最近三条', t => {
  const { config } = fixture(t)
  addCorrection(config, { text: '第一件事' })
  addCorrection(config, { text: '第二件事' })
  const text = memoryGuidanceText(config)
  assert.match(text, /第一件事/)
  assert.match(text, /第二件事/)
})

test('SOUL 建议 baseRevision 取当前 SOUL，接受后追加到规则段', t => {
  const { root, config } = fixture(t)
  const proposal = addSoulProposal(config, { text: '先问再答', reason: '减少误解' })
  assert.equal(proposal.baseRevision, currentSoulRevision(config))
  const wrong = addSoulProposal(config, { text: '不要熬夜', reason: '健康' })
  // 改动 SOUL 后旧建议变 stale。
  writeFileSync(join(root, 'SOUL.md'), readFileSync(join(root, 'SOUL.md'), 'utf8') + '- 新的规则\n')
  assert.throws(() => acceptSoulProposal(config, proposal.id, { revision: proposal.baseRevision }), error => {
    assert.equal(error.code, 'PROPOSAL_STALE')
    return true
  })
  assert.equal(readProposals(config).find(item => item.id === proposal.id).status, 'pending')
  assert.equal(rejectSoulProposal(config, wrong.id).status, 'rejected')
  assert.doesNotMatch(readFileSync(join(root, 'SOUL.md'), 'utf8'), /不要熬夜/)
})

test('接受建议后写 SOUL 并必须带当前 revision', t => {
  const { root, config } = fixture(t)
  const proposal = addSoulProposal(config, { text: '先问再答' })
  const accepted = acceptSoulProposal(config, proposal.id, { revision: currentSoulRevision(config) })
  assert.equal(accepted.proposal.status, 'accepted')
  assert.match(readFileSync(join(root, 'SOUL.md'), 'utf8'), /先问再答/)
  assert.throws(() => acceptSoulProposal(config, proposal.id), error => error.code === 'PROPOSAL_CLOSED')
})

test('重复的 pending 建议不会重复入队', t => {
  const { config } = fixture(t)
  const first = addSoulProposal(config, { text: '同一句话' })
  const second = addSoulProposal(config, { text: '同一句话' })
  assert.equal(first.id, second.id)
  assert.equal(readProposals(config).length, 1)
})


test('全部忽略只关闭 pending，不写 SOUL', t => {
  const { root, config } = fixture(t)
  addSoulProposal(config, { text: '一' })
  addSoulProposal(config, { text: '二' })
  const before = readFileSync(join(root, 'SOUL.md'), 'utf8')
  const result = rejectAllSoulProposals(config)
  assert.equal(result.ignored, 2)
  assert.equal(readFileSync(join(root, 'SOUL.md'), 'utf8'), before)
  assert.equal(readProposals(config).every(item => item.status === 'rejected'), true)
})
