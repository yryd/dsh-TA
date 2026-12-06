/**
 * 四件套身份注入：SOUL → self/ME → RECENT-MEMORY → 认识/USER → 称呼。
 *
 * - 空文件不输出标题；超限截断并标“已截断”；
 * - 读取一律经 withinHome，阻止 symlink 越界；
 * - IM reduced 模式只注入 SOUL（不含 self/RECENT/认识/称呼）。
 */

import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { CORE_FILES } from './constants.js'
import { isTaSession } from './gates.js'
import { imModeFor } from './settings/im.js'
import { withinHome } from './storage/index.js'
import { registeredTaToolNames } from './tools/index.js'

export { CORE_FILES }

const fileCache = new Map()
const imCache = new Map()

const IM_CACHE_MS = 30_000
const IM_SESSION_PREFIX = 'dsh-im-session-'

function cacheFor(config) {
  const key = String(config?.taHome ?? '')
  const cached = imCache.get(key)
  if (cached && Date.now() - cached.at < IM_CACHE_MS) return cached
  let mode = 'owner'
  try {
    mode = imModeFor(config)
  } catch {
    mode = 'owner'
  }
  const entry = { at: Date.now(), mode, sessions: readImSessions(config) }
  imCache.set(key, entry)
  return entry
}

function readImSessions(config) {
  const ids = new Set()
  try {
    const dir = typeof config?.imConnectDir === 'string' ? config.imConnectDir : ''
    if (dir) {
      const value = JSON.parse(readFileSync(resolve(dir, 'sessions.json'), 'utf8'))
      for (const key of Object.keys(value ?? {})) {
        const binding = value[key]
        if (typeof binding?.sessionId === 'string') ids.add(binding.sessionId)
        if (typeof binding?.dshSessionId === 'string') ids.add(binding.dshSessionId)
      }
    }
  } catch {
    /* 没有 im-connect 就不是 IM 会话 */
  }
  return ids
}

export function sessionIdOf(session) {
  const id = session?.id ?? session?.header?.id
  return typeof id === 'string' ? id : ''
}

/** IM 会话识别：sessionId 前缀，或 im-connect sessions.json 里出现过。 */
export function isImSession(config, session) {
  const id = sessionIdOf(session)
  if (!id) return false
  if (id.startsWith(IM_SESSION_PREFIX)) return true
  return cacheFor(config).sessions.has(id)
}

function readText(config, relative) {
  let target
  try {
    target = withinHome(relative, config)
  } catch {
    return ''
  }
  let stat
  try {
    stat = statSync(target)
  } catch {
    fileCache.delete(target)
    return ''
  }
  const cached = fileCache.get(target)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.text
  try {
    const text = readFileSync(target, 'utf8')
    fileCache.set(target, { mtimeMs: stat.mtimeMs, size: stat.size, text })
    return text
  } catch {
    return ''
  }
}

function truncate(text, cap) {
  const trimmed = String(text ?? '').trim()
  if (trimmed.length <= cap) return trimmed
  return `${trimmed.slice(0, cap)}\n…（已截断）`
}

function part(config, spec) {
  const text = truncate(readText(config, spec.path), spec.cap)
  return text ? `${spec.title}\n${text}` : ''
}

export function coreFileText(config, key) {
  const spec = CORE_FILES[key]
  return spec ? part(config, spec) : ''
}

export function addressText(config) {
  const address = typeof config?.addressAs === 'string'
    ? config.addressAs.split(/\r?\n/)[0].trim().slice(0, 40)
    : ''
  return address ? `对方希望你称呼 TA 为「${address}」` : ''
}

/** 人格段：四件套 + 称呼；IM reduced 只给 SOUL。 */
export function personaText(ctx, session, config = {}) {
  if (!isTaSession(ctx, session, config)) return ''
  const im = isImSession(config, session)
  const reduced = im && cacheFor(config).mode === 'reduced'
  const parts = [part(config, CORE_FILES.soul)]
  if (!reduced) {
    parts.push(part(config, CORE_FILES.self))
    parts.push(part(config, CORE_FILES.recent))
    parts.push(part(config, CORE_FILES.user))
    parts.push(addressText(config))
  }
  return parts.filter(Boolean).join('\n\n')
}

/**
 * 能力段：固定策略只留边界与禁止项；具体工具清单由当前会话的
 * 工具注册表生成，避免与工具定义重复维护。
 */
const CAPABILITY_BASE = [
  '# 我的能力边界',
  '',
  '我可以读取 $TA_HOME、网页，以及当前只读工具允许的其他路径。',
  '只读权限不是目录隔离；不要声称自己只能读 $TA_HOME。',
  '',
  '我不能：',
  '- 使用 shell、terminal、通用写文件、Office、MCP 或 subagent',
  '- 修改 SOUL',
  '- 修改旧日记',
  '- 写 $TA_HOME 之外的文件',
  '- 伪造记忆、经历或工具结果',
].join('\n')

export function capabilityText(ctx, session, config = {}) {
  if (!isTaSession(ctx, session, config)) return ''
  const tools = registeredTaToolNames(ctx, session)
  const lines = [CAPABILITY_BASE]
  if (tools.length > 0) {
    lines.push('', '当前可用的 ta_* 工具：', ...tools.map(name => `- ${name}`))
  } else {
    lines.push('', '具体工具清单以当前会话实际注册为准。')
  }
  lines.push('', '需要确认当前能力时，调用 ta_capabilities，不要猜。')
  return lines.join('\n')
}

/** 设置页/状态用的四件套摘要。 */
export function coreFileSummary(config) {
  const records = {}
  for (const [key, spec] of Object.entries(CORE_FILES)) {
    const text = readText(config, spec.path)
    records[key] = {
      path: spec.path,
      exists: text.trim().length > 0,
      chars: text.trim().length,
      cap: spec.cap,
      truncated: text.trim().length > spec.cap,
    }
  }
  return records
}
