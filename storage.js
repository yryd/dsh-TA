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
    timeZone: timeZoneOf(config),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

const VALID_TIME_ZONES = new Map()
const DEFAULT_TIME_ZONE = 'Asia/Shanghai'

function timeZoneOf(config) {
  const value = typeof config?.timezone === 'string' && config.timezone ? config.timezone : DEFAULT_TIME_ZONE
  const cached = VALID_TIME_ZONES.get(value)
  if (cached) return cached
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date(0))
    VALID_TIME_ZONES.set(value, value)
    return value
  } catch {
    VALID_TIME_ZONES.set(value, DEFAULT_TIME_ZONE)
    return DEFAULT_TIME_ZONE
  }
}

function dateParts(dateText) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText ?? ''))
  if (!match) throw new Error(`date must be YYYY-MM-DD: ${dateText}`)
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/** Wall-clock fields of one instant in the configured IANA time zone. */
function zonedParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const pick = type => Number(parts.find(part => part.type === type)?.value ?? 0)
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: pick('hour'),
    minute: pick('minute'),
    second: pick('second'),
  }
}

/**
 * UTC epoch milliseconds of local midnight for `dateText` in `timeZone`.
 *
 * A time zone is not a fixed offset, so the answer is found by guessing UTC
 * midnight and correcting with the zone's wall clock until the guess lands on
 * local midnight (2-3 rounds is enough for every IANA zone, including DST
 * transitions and zones whose offset changed historically).
 */
export function zonedMidnightUtc(dateText, timeZone) {
  const { year, month, day } = dateParts(dateText)
  const target = Date.UTC(year, month - 1, day)
  let guess = target
  for (let round = 0; round < 4; round += 1) {
    const parts = zonedParts(guess, timeZone)
    const seen = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
    const delta = seen - target
    if (delta === 0) break
    guess -= delta
  }
  return guess
}

/** `YYYY-MM-DD` of one instant in the configured time zone. */
export function localDateText(config, ms = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZoneOf(config),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms))
}

/** `HH:mm` of one instant in the configured time zone. */
export function localClockText(config, ms = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timeZoneOf(config),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const hour = parts.find(part => part.type === 'hour')?.value
  const minute = parts.find(part => part.type === 'minute')?.value
  return `${hour ?? '00'}:${minute ?? '00'}`
}

/** ISO-8601 text with the zone's real offset, e.g. 2026-12-04T23:00:03+08:00. */
export function zonedIso(config, ms = Date.now()) {
  const timeZone = timeZoneOf(config)
  const parts = zonedParts(ms, timeZone)
  const offsetMs = Date.UTC(
    parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second,
  ) - Math.floor(ms / 1000) * 1000
  const offsetMinutes = Math.round(offsetMs / 60_000)
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const offset = `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
  const pad = value => String(value).padStart(2, '0')
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}${offset}`
}

/** Add whole local calendar days to a `YYYY-MM-DD` text. */
export function addLocalDays(dateText, days) {
  const { year, month, day } = dateParts(dateText)
  const next = new Date(Date.UTC(year, month - 1, day + Number(days)))
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** 0 = Sunday ... 6 = Saturday for one local date. */
export function localWeekday(dateText, timeZone) {
  const noon = zonedMidnightUtc(dateText, timeZone) + 12 * 3_600_000
  const name = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(noon))
  const index = WEEKDAYS.indexOf(name)
  return index === -1 ? 0 : index
}

export function startOfLocalDay(config, dateText) {
  const date = typeof dateText === 'string' && dateText ? dateText : todayText(config)
  return zonedMidnightUtc(date, timeZoneOf(config))
}


export function localHourMinute(config) {
  return localClockText(config)
}
