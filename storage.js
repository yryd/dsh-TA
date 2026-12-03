import { createHash } from 'node:crypto'
import { accessSync, constants, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'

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


export function realPath(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  try {
    return realpathSync.native(value)
  } catch {
    return resolve(value)
  }
}

/**
 * True only for an ordinary Session whose cwd is Ta's home and whose current
 * preset is one of the configured Ta presets.
 */
export function withinHome(relative, config) {
  if (typeof relative !== 'string' || relative.length === 0) throw new Error('path is required')
  const base = realPath(config.taHome)
  const target = realPath(resolve(base, relative))
  if (target !== base && !target.startsWith(base + sep)) throw new Error('path is outside TA_HOME')
  return target
}

export function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temporary, text)
  renameSync(temporary, path)
}

export function readTextIfExists(path) {
  try {
    if (!statSync(path).isFile()) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

export function sha256Revision(text) {
  return `sha256:${createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')}`
}

export function ensureDir(path) {
  mkdirSync(path, { recursive: true })
}

export function isWritableDirectory(path) {
  try {
    if (!statSync(path).isDirectory()) return false
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

export function todayText(config) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

export function startOfLocalDay(config) {
  const date = todayText(config)
  if (config.timezone === 'Asia/Shanghai') return Date.parse(`${date}T00:00:00+08:00`)
  return new Date(`${date}T00:00:00`).getTime()
}


export function localHourMinute(config) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: config.timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date())
  const hour = parts.find(part => part.type === 'hour')?.value
  const minute = parts.find(part => part.type === 'minute')?.value
  return `${hour ?? '00'}:${minute ?? '00'}`
}
