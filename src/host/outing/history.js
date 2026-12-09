/**
 * state/outing-history.json：最近 20 次出门摘要。
 *
 * 首次读取且文件不存在时，从 outings/*.md 扫描初始化；旧记录用 destination
 * 当 keyword。history 不参与 02:00 清理。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage/index.js'

export const HISTORY_LIMIT = 20

export function outingHistoryPath(config) {
  return resolve(config.taHome, 'state/outing-history.json')
}

function unquote(value) {
  const text = String(value ?? '').trim()
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    try {
      return JSON.parse(text)
    } catch {
      return text.slice(1, -1)
    }
  }
  return text
}

function frontmatterOf(text) {
  return /^---\n([\s\S]*?)\n---/.exec(String(text ?? ''))?.[1] ?? ''
}

function fieldOf(frontmatter, name) {
  const match = new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(frontmatter)
  return match ? unquote(match[1]) : ''
}

function numberOrNull(value) {
  if (value === '' || value === undefined || value === null) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function followupOf(config, recordName) {
  try {
    const text = readFileSync(resolve(config.taHome, `inbox/${recordName.replace(/\.md$/, '')}.md`), 'utf8').trim()
    return text.slice(0, 800)
  } catch {
    return ''
  }
}

function normalizeEntry(value, config) {
  if (!value || typeof value !== 'object') return null
  const keyword = String(value.keyword ?? value.destination ?? '').trim()
  if (!keyword) return null
  const date = String(value.date ?? '').trim()
  const source = ['given', 'random', 'jurisdiction', 'memory'].includes(value.source)
    ? value.source
    : (keyword === '辖区' ? 'jurisdiction' : 'given')
  return {
    date,
    keyword,
    mode: ['deepen', 'explore'].includes(value.mode) ? value.mode : 'explore',
    source,
    ...(typeof value.seedSource === 'string' && value.seedSource ? { seedSource: value.seedSource } : {}),
    path: typeof value.path === 'string' ? value.path : '',
    followup: typeof value.followup === 'string' ? value.followup : '',
    costCny: numberOrNull(value.costCny),
    budgetStatus: typeof value.budgetStatus === 'string' ? value.budgetStatus : '',
    ...(typeof value.id === 'string' && value.id ? { id: value.id } : {}),
  }
}

export function readHistory(config, { initialize = true } = {}) {
  try {
    const value = JSON.parse(readFileSync(outingHistoryPath(config), 'utf8'))
    if (!Array.isArray(value)) throw new Error('invalid history')
    return value.map(item => normalizeEntry(item, config)).filter(Boolean).slice(0, HISTORY_LIMIT)
  } catch {
    if (!initialize) return []
  }
  const scanned = scanHistory(config)
  if (scanned.length > 0) {
    try {
      writeHistory(config, scanned)
    } catch {
      /* 初始化失败不影响本次读取 */
    }
  }
  return scanned
}

export function writeHistory(config, entries) {
  const list = entries
    .map(item => normalizeEntry(item, config))
    .filter(Boolean)
    .slice(0, HISTORY_LIMIT)
  writeAtomic(outingHistoryPath(config), JSON.stringify(list, null, 2) + '\n')
  return list
}

/** 从 outings/*.md 扫描最近记录，新到旧。 */
export function scanHistory(config) {
  const directory = resolve(config.taHome, 'outings')
  let names = []
  try {
    names = readdirSync(directory).filter(name => /^\d{4}-\d{2}-\d{2}-.*\.md$/.test(name)).sort().reverse()
  } catch {
    return []
  }
  const entries = []
  for (const name of names.slice(0, HISTORY_LIMIT)) {
    let text
    try {
      text = readFileSync(resolve(directory, name), 'utf8')
    } catch {
      continue
    }
    const frontmatter = frontmatterOf(text)
    const date = fieldOf(frontmatter, 'date') || name.slice(0, 10)
    const keyword = fieldOf(frontmatter, 'keyword') || fieldOf(frontmatter, 'destination')
    if (!keyword) continue
    entries.push({
      date,
      keyword,
      mode: fieldOf(frontmatter, 'mode') || 'explore',
      source: fieldOf(frontmatter, 'source') || (keyword === '辖区' ? 'jurisdiction' : 'given'),
      seedSource: fieldOf(frontmatter, 'seedSource') || '',
      path: `outings/${name}`,
      followup: followupOf(config, name),
      costCny: numberOrNull(fieldOf(frontmatter, 'cost_cny')),
      budgetStatus: fieldOf(frontmatter, 'budget_status') || '',
      id: fieldOf(frontmatter, 'id') || '',
    })
  }
  return entries
}

/** 新记录置顶，按 path 去重，最多 20 条。 */
export function appendHistory(config, entry) {
  const normalized = normalizeEntry(entry, config)
  if (!normalized) return readHistory(config)
  const current = readHistory(config)
  const next = [normalized, ...current.filter(item => !normalized.path || item.path !== normalized.path)]
  return writeHistory(config, next)
}

/**
 * 最近的出门摘要。生成完整提示词必须传 { initialize: false }，避免读取时初始化历史索引。
 */
export function recentOutings(config, limit = 3, { initialize = true } = {}) {
  let entries
  if (initialize) {
    entries = readHistory(config)
  } else {
    const stored = readHistory(config, { initialize: false })
    entries = stored.length > 0 ? stored : scanHistory(config)
  }
  return entries.slice(0, Math.max(1, limit))
}
