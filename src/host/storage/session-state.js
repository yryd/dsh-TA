import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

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
