/**
 * 会话读取游标 state/session-cursors.json。
 *
 * 维护不再全量扫描历史：每个会话只读 lastSeq 之后的事件。
 * 游标只在整次运行成功（或已明确消费）后由引擎写回；失败重试仍从旧游标读。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage/index.js'

export const CURSORS_FILE = 'state/session-cursors.json'

export function cursorsPath(config) {
  return resolve(config.taHome, CURSORS_FILE)
}

export function emptyCursors() {
  return { version: 1, sessions: {} }
}

export function readSessionCursors(config) {
  try {
    const value = JSON.parse(readFileSync(cursorsPath(config), 'utf8'))
    if (!value || typeof value !== 'object' || !value.sessions || typeof value.sessions !== 'object') {
      return emptyCursors()
    }
    return { version: 1, sessions: value.sessions }
  } catch {
    return emptyCursors()
  }
}

export function writeSessionCursors(config, cursors) {
  writeAtomic(cursorsPath(config), JSON.stringify(cursors, null, 2) + '\n')
  return cursors
}

export function lastSeqOf(cursors, sessionId) {
  const value = cursors?.sessions?.[sessionId]?.lastSeq
  return Number.isSafeInteger(value) && value >= 0 ? value : -1
}

export function advanceCursor(cursors, sessionId, { lastSeq, at = new Date().toISOString() }) {
  if (!Number.isSafeInteger(lastSeq) || lastSeq < 0) return cursors
  const sessions = cursors.sessions ??= {}
  const previous = lastSeqOf({ sessions }, sessionId)
  sessions[sessionId] = {
    lastSeq: Math.max(previous, lastSeq),
    lastReadAt: at,
  }
  return cursors
}
