import { resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'

const DEFAULT_TA_HOME = '~/TATA/home'
const DEFAULT_REME = 'http://127.0.0.1:2333'
const DEFAULT_PRESETS = ['ta']
const DEFAULT_PERMISSION = 'read-only'
const DEFAULT_STICKER_MIN_GAP_MINUTES = 30
const DEFAULT_STICKER_MAX_PER_DAY = 12
const DEFAULT_MAINTENANCE_TIME = '23:00'
const DEFAULT_MAINTENANCE_ATTEMPTS = 2
const DEFAULT_MAINTENANCE_RETRY_MINUTES = 30
const DEFAULT_MAINTENANCE_EFFORT = 'low'

/**
 * Host configuration schema. Its entry id is also the settings namespace
 * used by the client settings panel.
 */
export const Config = z.object({
  taHome: z.string().default(DEFAULT_TA_HOME).volatile(),
  remeEndpoint: z.string().default(DEFAULT_REME).volatile(),
  presets: z.array(z.string()).default(DEFAULT_PRESETS),
  permissionPreset: z.string().default(DEFAULT_PERMISSION),
  captureEnabled: z.boolean().default(true).volatile(),
  captureInterval: z.number().step(1).min(1).max(60).default(5).volatile(),
  timezone: z.string().default('Asia/Shanghai').volatile(),
  jurisdictions: z.array(z.string()).default(['~/dsh']).volatile(),
  heartbeatEnabled: z.boolean().default(false).volatile(),
  heartbeatActiveStart: z.string().default('08:00').volatile(),
  heartbeatActiveEnd: z.string().default('23:00').volatile(),
  /**
   * 0.4 起维护改由插件内定时器执行，不再创建回顾会话。
   * 该开关保留一个版本，只用于“是否创建/清理旧回顾日程任务”。
   */
  reviewScheduleEnabled: z.boolean().default(false).volatile(),
  maintenanceEnabled: z.boolean().default(true).volatile(),
  maintenanceTime: z.string().default(DEFAULT_MAINTENANCE_TIME).volatile(),
  weeklyDay: z.number().step(1).min(0).max(6).default(0).volatile(),
  /** 0.4.0 先关周更；0.4.1 打开 self/认识 周更。 */
  weeklyUpdateEnabled: z.boolean().default(false).volatile(),
  maintenanceReasoningEffort: z.string().default(DEFAULT_MAINTENANCE_EFFORT).volatile(),
  maintenanceMaxAttempts: z.number().step(1).min(1).max(5).default(DEFAULT_MAINTENANCE_ATTEMPTS).volatile(),
  maintenanceRetryMinutes: z.number().step(1).min(1).max(240).default(DEFAULT_MAINTENANCE_RETRY_MINUTES).volatile(),
  addressAs: z.string().default('').volatile(),
  imOwnerOnly: z.boolean().default(true).volatile(),
  dreamEnabled: z.boolean().default(true).volatile(),
  outingCleanupEnabled: z.boolean().default(true).volatile(),
  jurisdictionOutingEnabled: z.boolean().default(true).volatile(),
  jurisdictionOutingTime: z.string().default('22:45').volatile(),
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
]


export function expandHome(value) {
  if (typeof value !== 'string' || value.length === 0) return value
  if (value === '~') return process.env.HOME ?? value
  if (value.startsWith('~/')) return resolve(process.env.HOME ?? '~', value.slice(2))
  return resolve(value)
}

function configValue(input, key) {
  const value = input?.[key]
  return value !== null && typeof value === 'object' && typeof value.get === 'function'
    ? value.get()
    : value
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

  define('taHome', () => expandHome(read('taHome') || process.env.TA_HOME || DEFAULT_TA_HOME))
  define('remeEndpoint', () => String(read('remeEndpoint') || process.env.REME_URL || DEFAULT_REME).replace(/\/+$/, ''))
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
      : ['ta_visit', 'ta_read_session', 'ta_recent', 'ta_send_scout']
  })
  define('timezone', () => {
    const value = read('timezone')
    return typeof value === 'string' && value ? value : 'Asia/Shanghai'
  })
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
  define('reviewScheduleEnabled', () => read('reviewScheduleEnabled') === true)
  define('maintenanceEnabled', () => read('maintenanceEnabled') !== false)
  define('maintenanceTime', () => {
    const value = read('maintenanceTime')
    return typeof value === 'string' && /^\d{2}:\d{2}$/.test(value) ? value : DEFAULT_MAINTENANCE_TIME
  })
  define('weeklyDay', () => {
    const value = read('weeklyDay')
    return Number.isSafeInteger(value) && value >= 0 && value <= 6 ? value : 0
  })
  define('weeklyUpdateEnabled', () => read('weeklyUpdateEnabled') === true)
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
    return Array.isArray(value) && value.length > 0 ? value.map(String) : [expandHome('~/dsh')]
  })
  define('imConnectDir', () => expandHome(
    read('imConnectDir') || resolve(process.env.HOME ?? '~', '.dsh/dsh-im-connect'),
  ))
  return config
}
