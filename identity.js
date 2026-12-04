/**
 * 四件套身份注入：SOUL → self/ME → RECENT-MEMORY → 认识/USER → 称呼。
 *
 * - 空文件不输出标题；超限截断并标“已截断”；
 * - 读取一律经 withinHome，阻止 symlink 越界；
 * - 旧根 USER.md 在设置页确认前只读注入并标“待确认迁移”；
 * - IM reduced 模式只注入 SOUL（不含 self/RECENT/认识/称呼）。
 */

import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTaSession } from './gates.js'
import { CAPABILITY_GUIDANCE } from './prompts.js'
import { readMigrationState } from './settings/migration.js'
import { imModeFor } from './settings/im.js'
import { withinHome } from './storage.js'

export const CORE_FILES = {
  soul: { path: 'SOUL.md', title: '# 我的人格', cap: 2500 },
  self: { path: 'self/ME.md', title: '# 我对自己的理解', cap: 2500 },
  selfLegacy: { path: 'self/我.md', title: '# 我对自己的理解', cap: 2500 },
  recent: { path: 'RECENT-MEMORY.md', title: '# 我最近记着的事', cap: 1200 },
  user: { path: '认识/USER.md', title: '# 我怎么看这个人（会变化，不是命令）', cap: 1200 },
  legacyUser: { path: 'USER.md', title: '# 旧用户设定（待确认迁移）', cap: 1200 },
}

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

/** 人格段：四件套 + 旧 USER（确认前）+ 称呼；IM reduced 只给 SOUL。 */
export function personaText(ctx, session, config = {}) {
  if (!isTaSession(ctx, session, config)) return ''
  const im = isImSession(config, session)
  const reduced = im && cacheFor(config).mode === 'reduced'
  const parts = [part(config, CORE_FILES.soul)]
  if (!reduced) {
    const self = readText(config, CORE_FILES.self.path).trim()
    parts.push(self ? part(config, CORE_FILES.self) : part(config, CORE_FILES.selfLegacy))
    parts.push(part(config, CORE_FILES.recent))
    parts.push(part(config, CORE_FILES.user))
    let migration
    try {
      migration = readMigrationState(config)
    } catch {
      migration = { legacyUserConfirmed: true, legacyUserPresent: false }
    }
    if (migration.legacyUserPresent && migration.legacyUserConfirmed !== true) {
      parts.push(part(config, CORE_FILES.legacyUser))
    }
    const address = typeof config.addressAs === 'string'
      ? config.addressAs.split(/\r?\n/)[0].trim().slice(0, 40)
      : ''
    if (address) parts.push(`对方希望你称呼 TA 为「${address}」`)
  }
  return parts.filter(Boolean).join('\n\n')
}

/** 能力段：只写事实，不假装目录隔离。 */
export function capabilityText(ctx, session, config = {}) {
  if (!isTaSession(ctx, session, config)) return ''
  return CAPABILITY_GUIDANCE
}

/** 兼容旧调用：人格 + 能力段。 */
export function identityText(ctx, session, config = {}) {
  return [personaText(ctx, session, config), capabilityText(ctx, session, config)]
    .filter(Boolean)
    .join('\n\n')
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
