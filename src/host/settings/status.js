/**
 * 设置页状态聚合：人格与记忆文件、维护、SOUL 建议、IM。
 *
 * 状态全部从文件、配置与 im-connect 派生，不写任何状态文件。
 * ReMe 健康检查最多等 1.5s，任何失败都降级为状态值，不向上抛错。
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { coreFileSummary } from '../identity.js'
import { isWritableDirectory, readTextIfExists } from '../storage/index.js'
import { readHomeMarker } from './home.js'
import { readImState, imModeFor } from './im.js'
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
    return { state: 'unconfigured', endpoint, checkedAt: now(), message: '尚未配置长期记忆（ReMe）' }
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


function imState(config, ctx) {
  try {
    const state = readImState(config, ctx)
    const dmBindings = (state.accounts ?? []).filter(account => account.bound === true).length
    const mode = imModeFor(config, ctx)
    return {
      ...state,
      dmBindings,
      mode,
      warning: dmBindings > 1
        ? '检测到多个 IM 私聊绑定；已自动降级为 reduced（IM 只注入人格）'
        : (state.compatible === false && state.installed ? 'IM 配置与 TA 家不一致' : undefined),
    }
  } catch {
    return { installed: false, compatible: false, accounts: [], dmBindings: 0, mode: 'owner', error: '无法读取 IM 连接状态' }
  }
}

function maintenanceState(config, host) {
  if (!isDirectory(config?.taHome)) {
    return {
      enabled: config?.maintenanceEnabled === true,
      time: config?.maintenanceTime ?? '23:00',
      weeklyDay: config?.weeklyDay ?? 0,
      running: false,
      lastSuccessDate: null,
      lastAttemptAt: null,
      nextRetryAt: null,
      consecutiveFailures: 0,
      weekly: { anchor: null, lastSuccessAnchor: null, retryCount: 0 },
      scheduleMode: 'timer',
      lastRun: null,
    }
  }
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
    running: runtimeStatus?.running ?? Boolean(stored.currentRun),
    lastSuccessDate: stored.lastSuccessDate,
    lastAttemptAt: stored.lastAttemptAt,
    nextRetryAt: stored.nextRetryAt,
    consecutiveFailures: stored.consecutiveFailures,
    weekly: stored.weekly,
    scheduleMode: runtimeStatus?.scheduleMode ?? 'timer',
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
  const [reme, im] = await Promise.all([checkReme(config), Promise.resolve(imState(config, host?.ctx))])
  const operation = host?.lifecycle?.operation ?? null
  return {
    initialized,
    timezone: config.timezone || (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } })(),
    timezoneExplicit: typeof config.timezone === 'string' && config.timezone.length > 0,
    systemTimezone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } })(),
    lifecycle: operation ?? (initialized ? 'initialized' : 'uninitialized'),
    home,
    homeMarked,
    writable,
    existing,
    core,
    generated,
    maintenance: maintenanceState(config, host),
    reme,
    im,
    updatedAt: now(),
  }
}
