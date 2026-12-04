import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { localDateText, writeAtomic } from '../storage/index.js'
import { clamp01, clampSigned } from './values.js'

export const APPRAISAL_FILE = 'state/appraisals.jsonl'
export const APPRAISAL_LIMIT = 500

export function appraisalsPath(config) {
  return resolve(config.taHome, APPRAISAL_FILE)
}

export function readAppraisals(config) {
  let text = ''
  try {
    text = readFileSync(appraisalsPath(config), 'utf8')
  } catch {
    return []
  }
  const records = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object') records.push(value)
    } catch {
      /* 损坏行跳过 */
    }
  }
  return records
}

export function appendAppraisal(config, entry) {
  const record = {
    id: typeof entry?.id === 'string' && entry.id ? entry.id : `appraisal:${randomUUID()}`,
    at: typeof entry?.at === 'string' && entry.at ? entry.at : new Date().toISOString(),
    event: String(entry?.event ?? '').trim(),
    why: String(entry?.why ?? '').trim(),
    intensity: clamp01(entry?.intensity, 0),
    valence: clampSigned(entry?.valence, 0),
    energy: clamp01(entry?.energy, 0.6),
    attention: clamp01(entry?.attention, 0.6),
    label: typeof entry?.label === 'string' ? entry.label.slice(0, 20) : '',
    sources: Array.isArray(entry?.sources) ? entry.sources.map(String).slice(0, 10) : [],
    provenance: entry?.provenance === 'explicit' ? 'explicit' : 'inferred',
  }
  const kept = [...readAppraisals(config), record].slice(-APPRAISAL_LIMIT)
  writeAtomic(appraisalsPath(config), kept.map(item => JSON.stringify(item)).join('\n') + '\n')
  return record
}

/** 某天（默认今天）的 appraisal 条数；情绪整合只在该天有条目时运行。 */
export function appraisalCountForDay(config, dateText = localDateText(config)) {
  return readAppraisals(config).filter(item => localDateText(config, Date.parse(item.at ?? '')) === dateText).length
}
