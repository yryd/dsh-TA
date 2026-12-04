/**
 * 用户纠正与 SOUL 建议的记录/队列。
 *
 * - 纠正写入 state/pending-corrections.json，下一次对话注入；
 * - SOUL 建议写入 state/soul-proposals.jsonl，带 baseRevision；设置页只读展示，可清空，不写 SOUL。
 */

import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readTextIfExists, sha256Revision, withinHome, writeAtomic } from './storage/index.js'

export const CORRECTIONS_FILE = 'state/pending-corrections.json'
export const PROPOSALS_FILE = 'state/soul-proposals.jsonl'
export const PROPOSAL_STATUS = ['pending', 'accepted', 'rejected']
export const CORRECTION_KINDS = ['preference', 'fact', 'rule']

function hash(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

export function correctionsPath(config) {
  return resolve(config.taHome, CORRECTIONS_FILE)
}

export function readCorrections(config) {
  try {
    const value = JSON.parse(readFileSync(correctionsPath(config), 'utf8'))
    return {
      version: 1,
      items: Array.isArray(value?.items) ? value.items : [],
    }
  } catch {
    return { version: 1, items: [] }
  }
}

/**
 * 记录一条用户纠正；同文本去重（重复纠正只刷新时间）。
 * 返回该条记录。
 */
export function addCorrection(config, {
  text, kind = 'preference', sessionId, turn, now = new Date(),
} = {}) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!normalized) throw new Error('text is required')
  const allowedKind = CORRECTION_KINDS.includes(kind) ? kind : 'preference'
  const ledger = readCorrections(config)
  const existing = ledger.items.find(item => item && item.text === normalized)
  if (existing) {
    existing.repeatedAt = now.toISOString()
    existing.repeatCount = Number(existing.repeatCount ?? 1) + 1
    writeAtomic(correctionsPath(config), JSON.stringify(ledger, null, 2) + '\n')
    return existing
  }
  const item = {
    id: `correction:${randomUUID()}`,
    text: normalized.slice(0, 500),
    kind: allowedKind,
    createdAt: now.toISOString(),
    ...(sessionId ? { sessionId: String(sessionId) } : {}),
    ...(turn !== undefined ? { turn: String(turn) } : {}),
  }
  ledger.items.push(item)
  writeAtomic(correctionsPath(config), JSON.stringify(ledger, null, 2) + '\n')
  return item
}

export function proposalsPath(config) {
  return resolve(config.taHome, PROPOSALS_FILE)
}

export function readProposals(config) {
  let text = ''
  try {
    text = readFileSync(proposalsPath(config), 'utf8')
  } catch {
    return []
  }
  const proposals = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object') proposals.push(value)
    } catch {
      /* 损坏行跳过 */
    }
  }
  return proposals
}

function writeProposals(config, proposals) {
  writeAtomic(proposalsPath(config), proposals.map(item => JSON.stringify(item)).join('\n') + '\n')
}

/** 当前 SOUL revision，供建议的 baseRevision 使用。 */
export function currentSoulRevision(config) {
  let text = ''
  try {
    text = readTextIfExists(withinHome('SOUL.md', config)) ?? ''
  } catch {
    text = ''
  }
  return sha256Revision(text)
}

export function addSoulProposal(config, {
  text, reason, sessionId, turn, now = new Date(),
} = {}) {
  const body = String(text ?? '').trim()
  if (!body) throw new Error('text is required')
  const proposals = readProposals(config)
  const duplicate = proposals.find(item => item.status === 'pending' && hash(item.text) === hash(body))
  if (duplicate) return duplicate
  const proposal = {
    id: `proposal:${randomUUID()}`,
    text: body.slice(0, 4000),
    reason: String(reason ?? '').trim().slice(0, 2000),
    baseRevision: currentSoulRevision(config),
    status: 'pending',
    createdAt: now.toISOString(),
    ...(sessionId ? { sessionId: String(sessionId) } : {}),
    ...(turn !== undefined ? { turn: String(turn) } : {}),
  }
  writeProposals(config, [...proposals, proposal])
  return proposal
}

/** 清空建议队列；只删除建议记录，不写 SOUL。 */
export function clearSoulProposals(config) {
  const proposals = readProposals(config)
  const pending = proposals.filter(item => item?.status === 'pending').length
  writeProposals(config, [])
  return { cleared: proposals.length, pending }
}
