/**
 * 旧版 TA 家的迁移。
 *
 * 原则（修复方案 §2.4 / §4.2）：
 * - 旧 MEMORY.md / self/我.md 全文复制到新文件（允许临时超建议 cap，注入仍截断）；
 * - 目标已有内容时不覆盖，写 legacy/ 副本并记 warning；
 * - 根 USER.md 保留：确认前只读注入并标“待确认”，确认后停止注入；
 * - 先删旧回顾日程任务，再退役 ta-review 预设；旧文件一个都不删。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { readTextIfExists, writeAtomic } from '../storage.js'
import { removeReviewSchedule } from './schedule.js'

export const MIGRATION_FILE = 'state/migration.json'

const REQUIRED_DIRS = ['self', 'self/history', '认识', 'diary', 'notes', 'outings', 'inbox', 'state', 'legacy']

export function migrationPath(config) {
  return resolve(config.taHome, MIGRATION_FILE)
}

export function emptyMigrationState() {
  return {
    version: 1,
    migratedAt: null,
    legacyUserPresent: false,
    legacyUserConfirmed: false,
    legacyMemoryMoved: false,
    legacySelfMoved: false,
    reviewScheduleRemoved: false,
    presetMigration: 'pending',
    maintenanceDisabled: false,
    warnings: [],
  }
}

export function readMigrationState(config) {
  try {
    const value = JSON.parse(readFileSync(migrationPath(config), 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyMigrationState()
    return { ...emptyMigrationState(), ...value, warnings: Array.isArray(value.warnings) ? value.warnings : [] }
  } catch {
    return emptyMigrationState()
  }
}

export function writeMigrationState(config, state) {
  writeAtomic(migrationPath(config), JSON.stringify(state, null, 2) + '\n')
  return state
}

function readText(path) {
  const value = readTextIfExists(path)
  return typeof value === 'string' && value.trim() ? value : null
}

function copyLegacy(config, relative, text) {
  try {
    writeAtomic(resolve(config.taHome, relative), text)
    return true
  } catch {
    return false
  }
}

/** 是否是带有旧文件的 TA 家（用于决定旧家维护默认关闭）。 */
export function detectLegacyHome(home) {
  if (typeof home !== 'string' || !home) return false
  try {
    if (!existsSync(home)) return false
    const entries = new Set(readdirSync(home))
    return entries.has('MEMORY.md') || entries.has('USER.md') || existsSync(resolve(home, 'self/我.md'))
  } catch {
    return false
  }
}

/**
 * 启动/初始化时 best-effort 执行。可重复调用：已有文件不覆盖。
 * 返回 { migrated, state, warnings }。
 */
export async function migrateHome({ config, ctx, logger } = {}) {
  const home = config?.taHome
  if (typeof home !== 'string' || !home || !existsSync(home)) {
    return { migrated: false, skipped: 'no-home', state: emptyMigrationState(), warnings: [] }
  }
  const state = readMigrationState(config)
  const warnings = [...state.warnings]
  let changed = false
  const addWarning = message => {
    if (!warnings.includes(message)) {
      warnings.push(message)
      changed = true
    }
  }

  for (const relative of REQUIRED_DIRS) {
    try {
      mkdirSync(resolve(home, relative), { recursive: true })
    } catch {
      addWarning(`无法创建目录：${relative}`)
    }
  }

  // self/我.md → self/ME.md（全文复制，不删旧文件）
  const legacySelf = readText(resolve(home, 'self/我.md'))
  if (legacySelf) {
    const current = readText(resolve(home, 'self/ME.md'))
    if (!current) {
      if (copyLegacy(config, 'self/ME.md', legacySelf) && state.legacySelfMoved !== true) {
        state.legacySelfMoved = true
        changed = true
      }
    } else if (current.trim() !== legacySelf.trim()) {
      if (copyLegacy(config, 'legacy/self-我.md', legacySelf)) {
        addWarning('self/ME.md 已有内容，旧 self/我.md 已存到 legacy/self-我.md')
      }
    }
    if (state.legacySelfMoved !== true) {
      state.legacySelfMoved = true
      changed = true
    }
  }

  // MEMORY.md → 认识/USER.md（全文复制，注入时截断）
  const legacyMemory = readText(resolve(home, 'MEMORY.md'))
  if (legacyMemory) {
    const current = readText(resolve(home, '认识/USER.md'))
    if (!current) {
      if (copyLegacy(config, '认识/USER.md', legacyMemory)) {
        if (state.legacyMemoryMoved !== true) {
          state.legacyMemoryMoved = true
          changed = true
        }
        addWarning('旧 MEMORY.md 已全文复制到 认识/USER.md；旧文件保留')
      }
    } else if (current.trim() !== legacyMemory.trim()) {
      if (copyLegacy(config, 'legacy/MEMORY.md', legacyMemory)) {
        addWarning('认识/USER.md 已有内容，旧 MEMORY.md 已存到 legacy/MEMORY.md')
      }
    }
    if (state.legacyMemoryMoved !== true) {
      state.legacyMemoryMoved = true
      changed = true
    }
  }

  // 根 USER.md：保留，确认前只读注入
  const legacyUser = readText(resolve(home, 'USER.md'))
  if (legacyUser && state.legacyUserPresent !== true) {
    state.legacyUserPresent = true
    changed = true
  }
  // 兼容老版本：确认标记只升不降
  if (state.legacyUserConfirmed !== true && state.legacyUserPresent !== true && legacyUser) {
    state.legacyUserConfirmed = false
  }

  // 先删旧回顾日程任务（失败保留 ta-review 一个版本）
  if (state.reviewScheduleRemoved !== true) {
    try {
      const removed = await removeReviewSchedule(ctx, home, logger)
      const failed = (removed?.warnings ?? []).some(message => /失败|不可用|没有可读/.test(message))
      if (!failed) {
        state.reviewScheduleRemoved = true
        changed = true
      } else {
        for (const message of removed.warnings) addWarning(message)
      }
    } catch (error) {
      addWarning(`旧回顾任务清理失败：${error?.message ?? error}`)
    }
  }

  if (changed) state.migratedAt = new Date().toISOString()
  state.warnings = warnings
  if (changed || !existsSync(migrationPath(config))) {
    writeMigrationState(config, state)
  }
  return { migrated: changed, state, warnings }
}

/** 设置页确认迁移旧 USER.md：只写用户明确选择的目的地，不自动改 SOUL。 */
export function confirmLegacyUser(config, {
  destination = 'recognize', addressAs, soulRules,
} = {}) {
  const home = config.taHome
  const state = readMigrationState(config)
  const statements = []
  const legacyUser = readText(resolve(home, 'USER.md'))
  if (destination === 'recognize' && legacyUser) {
    const target = resolve(home, '认识/USER.md')
    const current = readText(target)
    if (!current) {
      writeAtomic(target, legacyUser)
      statements.push('旧 USER.md 已并入 认识/USER.md')
    } else if (!current.includes(legacyUser.trim())) {
      writeAtomic(target, `${current.trim()}\n\n## 旧用户设定\n${legacyUser.trim()}\n`)
      statements.push('旧 USER.md 已追加到 认识/USER.md')
    }
  }
  if (destination === 'address') {
    const value = typeof addressAs === 'string' ? addressAs.trim().slice(0, 40) : ''
    if (value) {
      statements.push(`称呼已设置为「${value}」`)
    } else if (legacyUser) {
      statements.push('旧 USER.md 内容较长，建议复制到称呼或认识')
    }
  }
  if (destination === 'soul') {
    const rules = typeof soulRules === 'string' ? soulRules.trim() : ''
    if (rules) {
      const soulPath = resolve(home, 'SOUL.md')
      const soul = readTextIfExists(soulPath) ?? ''
      const merged = /##\s*我遵守的规则/.test(soul)
        ? soul.replace(/(##\s*我遵守的规则\n)/, `$1- ${rules.split(/\r?\n/).join('\n- ')}\n`)
        : `${soul.trim()}\n\n## 我遵守的规则\n- ${rules.split(/\r?\n/).join('\n- ')}\n`
      writeAtomic(soulPath, merged)
      statements.push('用户确认的规则已写入 SOUL.md')
    }
  }
  state.legacyUserConfirmed = true
  state.migratedAt = state.migratedAt ?? new Date().toISOString()
  writeMigrationState(config, state)
  return { confirmed: true, destination, statements }
}
