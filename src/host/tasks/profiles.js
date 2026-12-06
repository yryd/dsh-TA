/**
 * 任务素材选择器：默认方案、home 覆盖、revision 与校验。
 *
 * 选择器只控制“预注入素材”；工具可读素材（工作区目录、网页）不在里面。
 * 第一版字段保持简单：时间范围、素材类型、是否含已消费素材、字数上限；
 * 工作区/外出另有少量工具读取范围字段。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTaHome } from '../settings/home.js'
import { SettingsError, badRequest, conflict } from '../settings/errors.js'
import { addLocalDays, sha256Revision, todayText, writeAtomic } from '../storage/index.js'

export const TASK_PROFILE_FILE = 'state/task-profiles.json'

export const MATERIAL_TYPES = ['chat', 'outing', 'note', 'diary', 'appraisal', 'correction']
export const TIME_RANGES = ['day', 'days7', 'all']

export const DEFAULT_TASK_PROFILES = {
  'review.emotion': {
    timeRange: 'day',
    types: ['appraisal'],
    includeConsumed: true,
    maxChars: 4000,
  },
  'review.recent': {
    timeRange: 'day',
    types: ['chat', 'outing', 'note', 'appraisal', 'correction'],
    includeConsumed: true,
    maxChars: 12000,
  },
  'review.self': {
    timeRange: 'days7',
    types: ['chat', 'outing', 'note', 'diary', 'appraisal', 'correction'],
    includeConsumed: true,
    maxChars: 12000,
  },
  'review.user': {
    timeRange: 'days7',
    types: ['chat', 'outing', 'note', 'diary', 'appraisal', 'correction'],
    includeConsumed: true,
    maxChars: 12000,
  },
  diary: {
    timeRange: 'day',
    types: ['chat', 'outing', 'note'],
    includeConsumed: true,
    maxChars: 12000,
  },
  outing: {
    historyCount: 3,
  },
}

export const TASK_PROFILE_KEYS = Object.keys(DEFAULT_TASK_PROFILES)
const KEY_SET = new Set(TASK_PROFILE_KEYS)

export function taskProfilesPath(config) {
  return resolve(config.taHome, TASK_PROFILE_FILE)
}

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function intInRange(value, min, max, fallback) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : fallback
}

function normalizeTypes(value, fallback) {
  if (!Array.isArray(value)) return fallback.slice()
  const result = []
  for (const item of value) {
    const type = String(item)
    if (MATERIAL_TYPES.includes(type) && !result.includes(type)) result.push(type)
  }
  return result
}

function normalizeProfile(key, value) {
  const fallback = DEFAULT_TASK_PROFILES[key]
  const input = plainObject(value) ? value : {}
  if (key === 'outing') {
    return {
      historyCount: intInRange(input.historyCount, 1, 10, fallback.historyCount),
    }
  }
  return {
    timeRange: TIME_RANGES.includes(input.timeRange) ? input.timeRange : fallback.timeRange,
    types: normalizeTypes(input.types, fallback.types),
    includeConsumed: input.includeConsumed !== false,
    maxChars: intInRange(input.maxChars, 1000, 12000, fallback.maxChars),
  }
}

function validatePatch(key, patch) {
  if (!plainObject(patch)) throw badRequest('TASK_PROFILE_INVALID', '素材方案必须是对象')
  if (patch.timeRange !== undefined && !TIME_RANGES.includes(String(patch.timeRange))) {
    throw badRequest('TASK_PROFILE_INVALID', `时间范围只能是 ${TIME_RANGES.join('、')}`)
  }
  if (patch.types !== undefined) {
    if (!Array.isArray(patch.types) || patch.types.some(type => !MATERIAL_TYPES.includes(String(type)))) {
      throw badRequest('TASK_PROFILE_INVALID', '素材类型不合法')
    }
  }
  if (patch.maxChars !== undefined) {
    const value = Number(patch.maxChars)
    if (!Number.isSafeInteger(value) || value < 1000 || value > 12000) {
      throw badRequest('TASK_PROFILE_INVALID', '字数上限必须是 1000–12000 的整数')
    }
  }
  if (patch.historyCount !== undefined) {
    const value = Number(patch.historyCount)
    if (!Number.isSafeInteger(value) || value < 1 || value > 10) {
      throw badRequest('TASK_PROFILE_INVALID', '历史条数必须是 1–10 的整数')
    }
  }
  for (const name of ['includeConsumed']) {
    if (patch[name] !== undefined && typeof patch[name] !== 'boolean') {
      throw badRequest('TASK_PROFILE_INVALID', `${name} 必须是布尔值`)
    }
  }
  if (key === 'outing' && patch.types !== undefined) {
    throw badRequest('TASK_PROFILE_INVALID', '出门方案不支持素材类型')
  }
}

function cloneProfile(profile) {
  return {
    ...profile,
    ...(Array.isArray(profile.types) ? { types: profile.types.slice() } : {}),
  }
}

function readStored(config) {
  try {
    const value = JSON.parse(readFileSync(taskProfilesPath(config), 'utf8'))
    return plainObject(value?.profiles) ? value.profiles : {}
  } catch {
    return {}
  }
}

function effectiveProfiles(stored) {
  const profiles = {}
  const custom = []
  for (const key of TASK_PROFILE_KEYS) {
    const source = plainObject(stored[key]) ? stored[key] : null
    profiles[key] = normalizeProfile(key, source ?? DEFAULT_TASK_PROFILES[key])
    if (source) custom.push(key)
  }
  return { profiles, custom }
}

function revisionOf(profiles) {
  return sha256Revision(JSON.stringify(profiles))
}

export function taskProfilesHomeReady(config) {
  const home = typeof config?.taHome === 'string' ? config.taHome : ''
  if (!home) return false
  try {
    return isTaHome(home)
  } catch {
    return false
  }
}

export function readTaskProfiles(config) {
  const stored = taskProfilesHomeReady(config) ? readStored(config) : {}
  const { profiles, custom } = effectiveProfiles(stored)
  return {
    homeReady: taskProfilesHomeReady(config),
    revision: revisionOf(profiles),
    custom,
    profiles,
  }
}

export function readTaskProfile(config, key) {
  if (!KEY_SET.has(String(key))) return null
  const all = readTaskProfiles(config)
  return {
    key,
    homeReady: all.homeReady,
    revision: all.revision,
    isCustom: all.custom.includes(key),
    default: cloneProfile(DEFAULT_TASK_PROFILES[key]),
    profile: cloneProfile(all.profiles[key]),
  }
}

function requireKey(key) {
  const value = String(key ?? '')
  if (!KEY_SET.has(value)) throw new SettingsError(404, 'TASK_PROFILE_NOT_FOUND', '没有这个任务素材方案')
  return value
}

export function writeTaskProfile(config, key, patch, { revision } = {}) {
  const profileKey = requireKey(key)
  if (!taskProfilesHomeReady(config)) {
    throw badRequest('TASK_HOME_UNINITIALIZED', '先创建 TA 的家，再修改任务素材选择')
  }
  if (typeof revision !== 'string' || revision.length === 0) {
    throw badRequest('TASK_PROFILE_REVISION_REQUIRED', '缺少版本号，请刷新后重试')
  }
  validatePatch(profileKey, patch)
  const current = readTaskProfiles(config)
  if (revision !== current.revision) {
    throw conflict('TASK_PROFILE_CONFLICT', '素材方案已被其他页面修改，请刷新后重试')
  }
  const stored = readStored(config)
  const next = normalizeProfile(profileKey, {
    ...(stored[profileKey] ?? {}),
    ...(plainObject(patch) ? patch : {}),
  })
  stored[profileKey] = next
  const effective = effectiveProfiles(stored)
  const nextRevision = revisionOf(effective.profiles)
  writeAtomic(taskProfilesPath(config), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    revision: nextRevision,
    profiles: stored,
  }, null, 2) + '\n')
  return {
    key: profileKey,
    revision: nextRevision,
    isCustom: true,
    default: cloneProfile(DEFAULT_TASK_PROFILES[profileKey]),
    profile: cloneProfile(effective.profiles[profileKey]),
  }
}

export function resetTaskProfile(config, key, { revision } = {}) {
  const profileKey = requireKey(key)
  if (!taskProfilesHomeReady(config)) {
    throw badRequest('TASK_HOME_UNINITIALIZED', '先创建 TA 的家，再修改任务素材选择')
  }
  const current = readTaskProfiles(config)
  if (typeof revision !== 'string' || revision.length === 0) {
    throw badRequest('TASK_PROFILE_REVISION_REQUIRED', '缺少版本号，请刷新后重试')
  }
  if (revision !== current.revision) {
    throw conflict('TASK_PROFILE_CONFLICT', '素材方案已被其他页面修改，请刷新后重试')
  }
  const stored = readStored(config)
  delete stored[profileKey]
  const effective = effectiveProfiles(stored)
  writeAtomic(taskProfilesPath(config), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    revision: revisionOf(effective.profiles),
    profiles: stored,
  }, null, 2) + '\n')
  return {
    key: profileKey,
    revision: revisionOf(effective.profiles),
    isCustom: false,
    default: cloneProfile(DEFAULT_TASK_PROFILES[profileKey]),
    profile: cloneProfile(effective.profiles[profileKey]),
  }
}

/** 按任务方案过滤已收集素材；具体阶段由调用方决定。 */
export function selectTaskMaterials(config, key, materials, {
  runDate = todayText(config),
} = {}) {
  const record = readTaskProfile(config, key)
  if (!record) throw new Error(`unknown task profile: ${key}`)
  const profile = record.profile
  const cutoff = profile.timeRange === 'days7'
    ? addLocalDays(runDate, -6)
    : null
  const allowed = new Set(Array.isArray(profile.types) ? profile.types : [])
  const selected = materials.filter(material => {
    if (!material || !allowed.has(material.kind)) return false
    if (material.consumedFor?.length && profile.includeConsumed === false) return false
    // pending correction 是“尚未 integrated”的待办，不按回顾窗口丢弃。
    if (material.kind !== 'correction' && profile.timeRange === 'day' && material.date && material.date !== runDate) return false
    if (material.kind !== 'correction' && cutoff && material.date && material.date < cutoff) return false
    return true
  })
  const limit = intInRange(profile.maxChars, 1000, 12000, 12000)
  let used = 0
  const kept = []
  const keptIds = new Set()
  for (const material of selected.filter(item => item.kind !== 'chat')) {
    const chars = Number(material.chars) || String(material.text ?? '').length
    if (used + chars > limit) continue
    used += chars
    keptIds.add(material.id)
  }
  for (const material of selected.filter(item => item.kind === 'chat')) {
    const chars = Number(material.chars) || String(material.text ?? '').length
    if (used + chars > limit) continue
    used += chars
    keptIds.add(material.id)
  }
  return selected.filter(material => keptIds.has(material.id))
}

export { normalizeProfile as normalizeTaskProfile }
