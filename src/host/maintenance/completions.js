/**
 * 薄触发会话的维护完成记录：只有这里的 success=true 才允许删除会话。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage/index.js'

export const COMPLETIONS_FILE = 'state/maintenance-completions.jsonl'
const COMPLETION_LIMIT = 200

export function completionsPath(config) {
  return resolve(config.taHome, COMPLETIONS_FILE)
}

export function readCompletions(config) {
  let text = ''
  try {
    text = readFileSync(completionsPath(config), 'utf8')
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

export function appendCompletion(config, entry) {
  const record = {
    sessionId: String(entry?.sessionId ?? ''),
    runId: String(entry?.runId ?? ''),
    runDate: String(entry?.runDate ?? ''),
    status: String(entry?.status ?? 'failed'),
    success: entry?.success === true,
    finishedAt: typeof entry?.finishedAt === 'string' ? entry.finishedAt : new Date().toISOString(),
  }
  if (!record.sessionId || !record.runId) return null
  const kept = [...readCompletions(config), record].slice(-COMPLETION_LIMIT)
  writeAtomic(completionsPath(config), kept.map(item => JSON.stringify(item)).join('\n') + '\n')
  return record
}

/** 某会话最近一次维护完成记录；没有则 null。 */
export function latestCompletion(config, sessionId) {
  const id = String(sessionId ?? '')
  if (!id) return null
  const records = readCompletions(config).filter(item => item.sessionId === id)
  return records.length ? records[records.length - 1] : null
}
