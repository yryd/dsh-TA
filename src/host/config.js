import { resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'

const DEFAULT_PRESETS = ['ta']
const DEFAULT_PERMISSION = 'read-only'
const DEFAULT_STICKER_MIN_GAP_MINUTES = 30
const DEFAULT_STICKER_MAX_PER_DAY = 12
const DEFAULT_MAINTENANCE_TIME = '23:00'
const DEFAULT_MAINTENANCE_ATTEMPTS = 2
const DEFAULT_MAINTENANCE_RETRY_MINUTES = 30
const DEFAULT_MAINTENANCE_EFFORT = 'low'
const DEFAULT_OUTING_WINDOW_START = '09:00'
const DEFAULT_OUTING_WINDOW_END = '21:30'
const DEFAULT_OUTING_DEEPEN_WEIGHT = 60
const DEFAULT_OUTING_TREND_SOURCES = ['bilibili', 'moegirl']
const OUTING_TREND_SOURCE_IDS = ['bilibili', 'moegirl', 'zhihu']
const OUTING_RANDOM_SOURCES = ['hybrid', 'corpus', 'trend', 'custom']

/**
 * Host configuration schema. Its entry id is also the settings namespace
 * used by the client settings panel.
 */
export const Config = z.object({
  taHome: z.string().default('').volatile(),
  remeEndpoint: z.string().default('').volatile(),
  presets: z.array(z.string()).default(DEFAULT_PRESETS),
  permissionPreset: z.string().default(DEFAULT_PERMISSION),
  captureEnabled: z.boolean().default(true).volatile(),
  captureInterval: z.number().step(1).min(1).max(60).default(5).volatile(),
  timezone: z.string().default('').volatile(),
  jurisdictions: z.array(z.string()).default([]).volatile(),
  heartbeatEnabled: z.boolean().default(false).volatile(),
  heartbeatActiveStart: z.string().default('08:00').volatile(),
  heartbeatActiveEnd: z.string().default('23:00').volatile(),
  maintenanceEnabled: z.boolean().default(true).volatile(),
  maintenanceTime: z.string().default(DEFAULT_MAINTENANCE_TIME).volatile(),
  weeklyDay: z.number().step(1).min(0).max(6).default(0).volatile(),
  maintenanceReasoningEffort: z.string().default(DEFAULT_MAINTENANCE_EFFORT).volatile(),
  maintenanceMaxAttempts: z.number().step(1).min(1).max(5).default(DEFAULT_MAINTENANCE_ATTEMPTS).volatile(),
  maintenanceRetryMinutes: z.number().step(1).min(1).max(240).default(DEFAULT_MAINTENANCE_RETRY_MINUTES).volatile(),
  addressAs: z.string().default('').volatile(),
  imOwnerOnly: z.boolean().default(true).volatile(),
  dreamEnabled: z.boolean().default(true).volatile(),
  outingCleanupEnabled: z.boolean().default(true).volatile(),
  jurisdictionOutingEnabled: z.boolean().default(true).volatile(),
  jurisdictionOutingTime: z.string().default('22:45').volatile(),
  outingEnabled: z.boolean().default(true).volatile(),
  outingWindowStart: z.string().default(DEFAULT_OUTING_WINDOW_START).volatile(),
  outingWindowEnd: z.string().default(DEFAULT_OUTING_WINDOW_END).volatile(),
  outingDeepenWeight: z.number().step(1).min(0).max(100).default(DEFAULT_OUTING_DEEPEN_WEIGHT).volatile(),
  outingRandomSource: z.string().default('hybrid').volatile(),
  outingTrendSources: z.array(z.string()).default(DEFAULT_OUTING_TREND_SOURCES).volatile(),
  outingSuggestEnabled: z.boolean().default(false).volatile(),
  outingSearchProvider: z.string().default('web').volatile(),
  outingMaxPerDay: z.number().step(1).min(1).max(20).default(4).volatile(),
  outingStaleMinutes: z.number().step(1).min(1).max(240).default(20).volatile(),
  outingMaxChars: z.number().step(1).min(100).max(50000).default(6000).volatile(),
  outingBudgetEnabled: z.boolean().default(true).volatile(),
  outingBudgetPerDayCny: z.number().min(0).default(1).volatile(),
  outingBudgetPerTripCny: z.number().min(0).default(0.3).volatile(),
  outingUnpricedTokenCap: z.number().step(1).min(1000).max(10000000).default(200000).volatile(),
  outingCustomUrl: z.string().default('').volatile(),
  outingCustomJsonPath: z.string().default('').volatile(),
  outingCustomHeader: z.string().default('').volatile(),
  outingCustomTimeoutMs: z.number().step(1).min(1000).max(60000).default(8000).volatile(),
  stickerMinGapMinutes: z.number().step(1).min(0).max(1440).default(DEFAULT_STICKER_MIN_GAP_MINUTES),
  stickerMaxPerDay: z.number().step(1).min(1).max(100).default(DEFAULT_STICKER_MAX_PER_DAY),
})

const DEFAULT_UNTRUSTED_TOOLS = [
  'web_search',
  'web_fetch',
  'ta_visit',
  'ta_read_session',
  'ta_recent',
  'ta_send_scout',
  'ta_outing_search',
  'ta_outing_read',
]


export function expandHome(value) {
  if (typeof value !== 'string' || value.length === 0) return value
  if (value === '~') return process.env.HOME ?? value
  if (value.startsWith('~/')) return resolve(process.env.HOME ?? '~', value.slice(2))
  return resolve(value)
}

/** 未显式配置时跟随系统；非法配置也回退系统而不是写死某个地区。 */
export function systemTimeZone() {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof zone === 'string' && zone) {
      new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(0))
      return zone
    }
  } catch {
    /* fall through */
  }
  return 'UTC'
}

function validTimeZone(value) {
  if (typeof value !== 'string' || !value) return false
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: value }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

function configValue(input, key) {
  const value = input?.[key]
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
}

function timeOf(value, fallback) {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : fallback
}

function moneyOf(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.min(100000, number) : fallback
}

/**
 * Normalize the entry config once, but keep getters for volatile fields so a
 * settings-panel write is visible to already-running timers and tool closures.
 */
export function normalizeConfig(input = {}) {
  const config = {}
  const read = key => configValue(input, key)
  const define = (key, getter) => {
    Object.defineProperty(config, key, { enumerable: true, configurable: true, get: getter })
  }

  define('taHome', () => {
    const value = read('taHome') || process.env.TA_HOME || ''
    return typeof value === 'string' && value ? expandHome(value) : ''
  })
  define('remeEndpoint', () => {
    const value = read('remeEndpoint') || process.env.REME_URL || ''
    return typeof value === 'string' ? value.replace(/\/+$/, '') : ''
  })
  define('presets', () => {
    const value = read('presets')
    return Array.isArray(value) && value.length > 0 ? value.map(String) : DEFAULT_PRESETS
  })
  define('permissionPreset', () => {
    const value = read('permissionPreset')
    return typeof value === 'string' && value ? value : DEFAULT_PERMISSION
  })
  define('requestTimeoutMs', () => {
    const value = read('requestTimeoutMs')
    return Number.isFinite(value) && value > 0 ? value : 10000
  })
  define('captureEnabled', () => read('captureEnabled') !== false)
  define('captureInterval', () => {
    const value = read('captureInterval')
    return Number.isSafeInteger(value) && value > 0 ? value : 5
  })
  define('untrustedTools', () => {
    const value = read('untrustedTools')
    return Array.isArray(value) && value.length > 0 ? value.map(String) : DEFAULT_UNTRUSTED_TOOLS
  })
  define('captureExcludedTools', () => {
    const value = read('captureExcludedTools')
    return Array.isArray(value) && value.length > 0
      ? value.map(String)
      : ['ta_visit', 'ta_read_session', 'ta_recent', 'ta_send_scout', 'ta_outing_search', 'ta_outing_read']
  })
  define('timezone', () => {
    const value = read('timezone')
    return validTimeZone(value) ? value : systemTimeZone()
  })
  define('timezoneExplicit', () => validTimeZone(read('timezone')))
  define('outboxDir', () => {
    const value = read('outboxDir')
    return typeof value === 'string' && value ? value : 'state/capture/outbox'
  })
  define('internalSessions', () => {
    const value = read('internalSessions')
    return typeof value === 'string' && value ? value : 'state/internal-sessions.json'
  })
  define('sessionMap', () => {
    const value = read('sessionMap')
    return typeof value === 'string' && value ? value : 'state/session-map.json'
  })
  define('autoMemoryTimeoutMs', () => {
    const value = read('autoMemoryTimeoutMs')
    return Number.isFinite(value) && value > 0 ? value : 120000
  })
  define('dreamEnabled', () => read('dreamEnabled') !== false)
  define('maintenanceEnabled', () => read('maintenanceEnabled') !== false)
  define('weeklyDay', () => {
    const value = read('weeklyDay')
    return Number.isSafeInteger(value) && value >= 0 && value <= 6 ? value : 0
  })
  define('maintenanceTime', () => {
    const value = read('maintenanceTime')
    return typeof value === 'string' && /^\d{2}:\d{2}$/.test(value) ? value : DEFAULT_MAINTENANCE_TIME
  })
  define('maintenanceReasoningEffort', () => {
    const value = read('maintenanceReasoningEffort')
    return ['off', 'low', 'high', 'max'].includes(value) ? value : DEFAULT_MAINTENANCE_EFFORT
  })
  define('maintenanceMaxAttempts', () => {
    const value = read('maintenanceMaxAttempts')
    return Number.isSafeInteger(value) && value >= 1 && value <= 5 ? value : DEFAULT_MAINTENANCE_ATTEMPTS
  })
  define('maintenanceRetryMinutes', () => {
    const value = read('maintenanceRetryMinutes')
    return Number.isSafeInteger(value) && value >= 1 && value <= 240 ? value : DEFAULT_MAINTENANCE_RETRY_MINUTES
  })
  define('addressAs', () => {
    const value = read('addressAs')
    return typeof value === 'string' ? value.split(/\r?\n/)[0].trim().slice(0, 40) : ''
  })
  define('imOwnerOnly', () => read('imOwnerOnly') !== false)
  define('heartbeatEnabled', () => read('heartbeatEnabled') === true)
  define('heartbeatActiveStart', () => {
    const value = read('heartbeatActiveStart')
    return typeof value === 'string' && value ? value : '08:00'
  })
  define('heartbeatActiveEnd', () => {
    const value = read('heartbeatActiveEnd')
    return typeof value === 'string' && value ? value : '23:00'
  })
  define('outingCleanupEnabled', () => read('outingCleanupEnabled') !== false)
  define('jurisdictionOutingEnabled', () => read('jurisdictionOutingEnabled') !== false)
  define('jurisdictionOutingTime', () => {
    const value = read('jurisdictionOutingTime')
    return typeof value === 'string' && value ? value : '22:45'
  })
  define('outingEnabled', () => read('outingEnabled') !== false)
  define('outingWindowStart', () => timeOf(read('outingWindowStart'), DEFAULT_OUTING_WINDOW_START))
  define('outingWindowEnd', () => timeOf(read('outingWindowEnd'), DEFAULT_OUTING_WINDOW_END))
  define('outingDeepenWeight', () => {
    const value = Number(read('outingDeepenWeight'))
    return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : DEFAULT_OUTING_DEEPEN_WEIGHT
  })
  define('outingRandomSource', () => {
    const value = read('outingRandomSource')
    return OUTING_RANDOM_SOURCES.includes(value) ? value : 'hybrid'
  })
  define('outingTrendSources', () => {
    const value = read('outingTrendSources')
    return Array.isArray(value)
      ? value.map(String).filter(item => OUTING_TREND_SOURCE_IDS.includes(item))
      : DEFAULT_OUTING_TREND_SOURCES.slice()
  })
  define('outingSuggestEnabled', () => read('outingSuggestEnabled') === true)
  define('outingSearchProvider', () => {
    const value = read('outingSearchProvider')
    return typeof value === 'string' && value ? value : 'web'
  })
  define('outingMaxPerDay', () => {
    const value = Number(read('outingMaxPerDay'))
    return Number.isSafeInteger(value) && value >= 1 ? Math.min(20, value) : 4
  })
  define('outingStaleMinutes', () => {
    const value = Number(read('outingStaleMinutes'))
    return Number.isFinite(value) && value >= 1 ? Math.min(240, Math.round(value)) : 20
  })
  define('outingMaxChars', () => {
    const value = Number(read('outingMaxChars'))
    return Number.isSafeInteger(value) && value >= 100 ? Math.min(50000, value) : 6000
  })
  define('outingBudgetEnabled', () => read('outingBudgetEnabled') !== false)
  define('outingBudgetPerDayCny', () => moneyOf(read('outingBudgetPerDayCny'), 1))
  define('outingBudgetPerTripCny', () => moneyOf(read('outingBudgetPerTripCny'), 0.3))
  define('outingUnpricedTokenCap', () => {
    const value = Number(read('outingUnpricedTokenCap'))
    return Number.isSafeInteger(value) && value >= 1000 ? value : 200000
  })
  define('outingCustomUrl', () => {
    const value = read('outingCustomUrl')
    return typeof value === 'string' ? value.trim() : ''
  })
  define('outingCustomJsonPath', () => {
    const value = read('outingCustomJsonPath')
    return typeof value === 'string' ? value.trim() : ''
  })
  define('outingCustomHeader', () => {
    const value = read('outingCustomHeader')
    return typeof value === 'string' ? value.trim() : ''
  })
  define('outingCustomTimeoutMs', () => {
    const value = Number(read('outingCustomTimeoutMs'))
    return Number.isSafeInteger(value) && value >= 1000 ? Math.min(60000, value) : 8000
  })
  define('stickerMinGapMinutes', () => {
    const value = read('stickerMinGapMinutes')
    return Number.isFinite(value) && value >= 0 ? value : DEFAULT_STICKER_MIN_GAP_MINUTES
  })
  define('stickerMaxPerDay', () => {
    const value = read('stickerMaxPerDay')
    return Number.isSafeInteger(value) && value >= 1 ? value : DEFAULT_STICKER_MAX_PER_DAY
  })
  define('jurisdictions', () => {
    const value = read('jurisdictions')
    return Array.isArray(value) ? value.map(String).filter(Boolean) : []
  })
  define('imConnectDir', () => expandHome(
    read('imConnectDir') || resolve(process.env.HOME ?? '~', '.dsh/dsh-im-connect'),
  ))
  return config
}
