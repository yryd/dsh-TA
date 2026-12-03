/**
 * 设置页状态聚合。
 *
 * 状态全部从文件、配置与 im-connect 派生，不写任何状态文件。
 * ReMe 健康检查最多等 1.5s，任何失败都降级为状态值，不向上抛错。
 */

import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isWritableDirectory, readTextIfExists } from '../storage.js'
import { PERSONA_BUDGETS } from './defaults.js'
import { readHomeMarker } from './home.js'
import { readImState } from './im.js'
import { readPersona } from './persona.js'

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
      // 当前 ReMe（0.4.2.3）要求带 JSON body，空对象即可。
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

function personaState(config, existing) {
  const empty = { soul: false, user: false, soulChars: 0, userChars: 0 }
  if (!existing) {
    return { ...empty, soulBudget: PERSONA_BUDGETS.soul, userBudget: PERSONA_BUDGETS.user }
  }
  let record
  try {
    record = readPersona(config)
  } catch {
    // 人设文件不可读（例如被替换成指向家目录外的符号链接）时按空人设降级。
    record = { soul: '', user: '' }
  }
  return {
    soul: record.soul.trim().length > 0,
    user: record.user.trim().length > 0,
    soulChars: record.soul.length,
    userChars: record.user.length,
    soulBudget: PERSONA_BUDGETS.soul,
    userBudget: PERSONA_BUDGETS.user,
  }
}

/** TA 生成的内容：MEMORY.md、self/我.md、日记数量与最新一篇的日期。 */
function generatedState(home) {
  const empty = { memory: false, self: false, diaryCount: 0, latestDiary: null }
  if (!home) return empty
  const memory = readTextIfExists(join(home, 'MEMORY.md')) !== undefined
  const self = readTextIfExists(join(home, 'self', '我.md')) !== undefined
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
  return { memory, self, diaryCount, latestDiary }
}

function imState(config) {
  try {
    return readImState(config)
  } catch {
    return { installed: false, compatible: false, accounts: [], error: '无法读取 IM 连接状态' }
  }
}

/**
 * host = { ctx, config, lifecycle }；也接受直接传 config，便于内部复用。
 * lifecycle.operation 非空时（reincarnating）优先生效。
 */
export async function readStatus(host) {
  const config = host?.config ?? host ?? {}
  const home = typeof config?.taHome === 'string' ? config.taHome : ''
  const existing = isDirectory(home)
  const marker = existing ? readHomeMarker(home) : { exists: false, valid: false }
  const homeMarked = existing && marker.valid
  const writable = existing && isWritableDirectory(home)
  const persona = personaState(config, existing)
  // 初始化只取决于「家」：有效标记，或带人设的老家。人设内容可以稍后补。
  const initialized = existing && (homeMarked || persona.soul || persona.user)
  const generated = existing ? generatedState(home) : generatedState('')
  const [reme, im] = await Promise.all([checkReme(config), Promise.resolve(imState(config))])
  const operation = host?.lifecycle?.operation ?? null
  return {
    initialized,
    lifecycle: operation ?? (initialized ? 'initialized' : 'uninitialized'),
    home,
    homeMarked,
    writable,
    existing,
    persona,
    generated,
    reme,
    im,
    updatedAt: now(),
  }
}
