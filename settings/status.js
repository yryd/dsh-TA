/**
 * 设置页状态聚合：四件套、维护、迁移、SOUL 建议、IM。
 *
 * 状态全部从文件、配置与 im-connect 派生，不写任何状态文件。
 * ReMe 健康检查最多等 1.5s，任何失败都降级为状态值，不向上抛错。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { coreFileSummary } from '../identity.js'
import { isWritableDirectory, readTextIfExists } from '../storage.js'
import { PERSONA_BUDGETS } from './defaults.js'
import { readHomeMarker } from './home.js'
import { readImState, imModeFor } from './im.js'
import { readMigrationState } from './migration.js'
import { readMaintenanceState } from '../maintenance/state.js'
import { readRuns } from '../maintenance/runs.js'

const REME_TIMEOUT_MS = 1500
const DIARY_FILE_PATTERN = /^(\d{4}-\d{2}-\d{2})\.md$/

function now() {
  return new Date().toISOString()
}

function isDirectory(path) {
  if (typeof path !== 'string' || path.length === 0) return false
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** ReMe 健康检查：POST /health_check，兼容 success / metadata.health / answer 三种成功标志。 */
async function checkReme(config) {
  const endpoint = String(config?.remeEndpoint ?? '').replace(/\/+$/, '')
  if (!endpoint) {
    return { state: 'disconnected', endpoint, checkedAt: now(), message: '尚未配置 ReMe 地址' }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REME_TIMEOUT_MS)
  try {
    const response = await fetch(`${endpoint}/health_check`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: controller.signal,
    })
    if (!response.ok) {
      return { state: 'error', endpoint, checkedAt: now(), message: `ReMe 健康检查失败：HTTP ${response.status}` }
    }
    let data
    try {
      data = await response.json()
    } catch {
      return { state: 'error', endpoint, checkedAt: now(), message: 'ReMe 健康检查返回的内容不是 JSON' }
    }
    if (data?.success === false || data?.metadata?.health?.healthy === false) {
      const detail = typeof data?.error === 'string' && data.error ? data.error : ''
      return {
        state: 'error',
        endpoint,
        checkedAt: now(),
        message: detail ? `ReMe 报告异常：${detail}` : 'ReMe 报告自身不健康',
      }
    }
    if (data?.success === true || data?.metadata?.health?.healthy === true || typeof data?.answer === 'string') {
      return { state: 'connected', endpoint, checkedAt: now() }
    }
    return { state: 'error', endpoint, checkedAt: now(), message: 'ReMe 健康检查返回无法识别的响应' }
  } catch {
    return {
      state: 'disconnected',
      endpoint,
      checkedAt: now(),
      message: controller.signal.aborted ? 'ReMe 健康检查超时' : '无法连接 ReMe',
    }
  } finally {
    clearTimeout(timer)
  }
}

function generatedState(home) {
  const empty = { diaryCount: 0, latestDiary: null }
  if (!home) return empty
  let diaryCount = 0
  let latestDiary = null
  try {
    for (const entry of readdirSync(join(home, 'diary'), { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const match = DIARY_FILE_PATTERN.exec(entry.name)
      if (!match) continue
      diaryCount += 1
      if (latestDiary === null || match[1] > latestDiary) latestDiary = match[1]
    }
  } catch {
    /* 没有日记目录就按 0 篇处理 */
  }
  return { diaryCount, latestDiary }
}

function pendingProposalCount(config, home) {
  try {
    const text = readFileSync(join(home, 'state/soul-proposals.jsonl'), 'utf8')
    let count = 0
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const value = JSON.parse(line)
        if (value && value.status !== 'accepted' && value.status !== 'rejected') count += 1
      } catch {
        /* 损坏行忽略 */
      }
    }
    return count
  } catch {
    return 0
  }
}

function imState(config) {
  try {
    const state = readImState(config)
    const dmBindings = (state.accounts ?? []).filter(account => account.bound === true).length
    const mode = imModeFor(config)
    return {
      ...state,
      dmBindings,
      mode,
      warning: dmBindings > 1
        ? '检测到多个 IM 私聊绑定；已自动降级为 reduced（IM 不注入 self/RECENT/认识）'
        : (state.compatible === false && state.installed ? 'IM 配置与 TA 家不一致' : undefined),
    }
  } catch {
    return { installed: false, compatible: false, accounts: [], dmBindings: 0, mode: 'owner', error: '无法读取 IM 连接状态' }
  }
}

function maintenanceState(config, host) {
  let runtimeStatus = null
  try {
    runtimeStatus = host?.runtime?.maintenanceStatus?.() ?? null
  } catch {
    runtimeStatus = null
  }
  const stored = readMaintenanceState(config)
  const latest = readRuns(config).at(-1) ?? null
  return {
    enabled: config?.maintenanceEnabled === true,
    time: config?.maintenanceTime ?? '23:00',
    weeklyDay: config?.weeklyDay ?? 0,
    weeklyUpdateEnabled: config?.weeklyUpdateEnabled === true,
    running: runtimeStatus?.running ?? Boolean(stored.currentRun),
    lastSuccessDate: stored.lastSuccessDate,
    lastAttemptAt: stored.lastAttemptAt,
    nextRetryAt: stored.nextRetryAt,
    consecutiveFailures: stored.consecutiveFailures,
    weekly: stored.weekly,
    lastRun: latest ?? stored.lastRun,
  }
}

/**
 * host = { ctx, config, lifecycle, runtime }；也接受直接传 config。
 */
export async function readStatus(host) {
  const config = host?.config ?? host ?? {}
  const home = typeof config?.taHome === 'string' ? config.taHome : ''
  const existing = isDirectory(home)
  const marker = existing ? readHomeMarker(home) : { exists: false, valid: false }
  const homeMarked = existing && marker.valid
  const writable = existing && isWritableDirectory(home)
  const core = existing ? coreFileSummary(config) : {}
  const initialized = existing && (homeMarked || Boolean(core?.soul?.exists))
  const generated = existing ? generatedState(home) : generatedState('')
  const migration = existing
    ? readMigrationState(config)
    : { legacyUserPresent: false, legacyUserConfirmed: false, warnings: [] }
  const [reme, im] = await Promise.all([checkReme(config), Promise.resolve(imState(config))])
  const operation = host?.lifecycle?.operation ?? null
  return {
    initialized,
    lifecycle: operation ?? (initialized ? 'initialized' : 'uninitialized'),
    home,
    homeMarked,
    writable,
    existing,
    core,
    persona: {
      soul: Boolean(core?.soul?.exists),
      soulChars: core?.soul?.chars ?? 0,
      soulBudget: PERSONA_BUDGETS.soul,
      soulTruncated: core?.soul?.truncated ?? false,
    },
    generated,
    maintenance: maintenanceState(config, host),
    migration: {
      legacyUserPresent: migration.legacyUserPresent === true,
      legacyUserConfirmed: migration.legacyUserConfirmed === true,
      legacyMemoryMoved: migration.legacyMemoryMoved === true,
      legacySelfMoved: migration.legacySelfMoved === true,
      reviewScheduleRemoved: migration.reviewScheduleRemoved === true,
      warnings: migration.warnings ?? [],
      maintenancePaused: migration.legacyUserPresent === true && migration.legacyUserConfirmed !== true,
    },
    soulProposals: { pending: existing ? pendingProposalCount(config, home) : 0 },
    reme,
    im,
    updatedAt: now(),
  }
}
