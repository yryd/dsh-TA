import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from './fs.js'

/** ReMe 会话 id → DSH 会话 id；只作诊断映射，不阻塞 capture。 */
export function recordSessionMap(config, dshSessionId, remeSessionId) {
  try {
    const path = resolve(config.taHome, config.sessionMap)
    let value = {}
    try {
      value = JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      value = {}
    }
    if (value[remeSessionId] === dshSessionId) return
    value[remeSessionId] = dshSessionId
    mkdirSync(resolve(config.taHome, 'state'), { recursive: true })
    const temporary = `${path}.tmp`
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n')
    renameSync(temporary, path)
  } catch {
    /* mapping is diagnostic; capture must not fail for it */
  }
}

export function readInternalSessions(config) {
  try {
    const value = JSON.parse(readFileSync(resolve(config.taHome, config.internalSessions), 'utf8'))
    return Array.isArray(value) ? value : (value && typeof value === 'object' ? value : {})
  } catch {
    return {}
  }
}

export function internalSessionIds(config) {
  const value = readInternalSessions(config)
  const ids = Array.isArray(value) ? value : Object.keys(value)
  return new Set(ids.filter(id => typeof id === 'string'))
}

/** 会话删除后移除内部会话标记，避免下次启动重复扫描。 */
export function removeInternalSession(config, sessionId) {
  try {
    const id = String(sessionId ?? '')
    if (!id) return
    const path = resolve(config.taHome, config.internalSessions)
    const value = readInternalSessions(config)
    const next = Array.isArray(value)
      ? Object.fromEntries(value.map(item => [String(item), 'other']))
      : { ...(value && typeof value === 'object' ? value : {}) }
    if (next[id] === undefined) return
    delete next[id]
    writeAtomic(path, JSON.stringify(next, null, 2) + '\n')
  } catch {
    /* 清理失败不应阻塞会话删除 */
  }
}
