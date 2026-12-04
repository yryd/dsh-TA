import { readFileSync, readdirSync, statSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import { expandHome } from './config.js'
import { captureMessage } from './memory/messages.js'
import { realPath, startOfLocalDay } from './storage/index.js'

function jurisdictionRoots(config) {
  if (!Array.isArray(config.jurisdictions)) return []
  return config.jurisdictions
    .filter(root => typeof root === 'string' && root.trim())
    .map(root => realPath(expandHome(root.trim())))
}

function resolveJurisdiction(config, value) {
  const roots = jurisdictionRoots(config)
  if (roots.length === 0) throw new Error('还没有配置可查看的目录')
  if (typeof value === 'string' && value.trim()) {
    const candidates = value.startsWith('/')
      ? [value]
      : roots.map(root => resolve(root, value))
    for (const candidate of candidates) {
      const target = realPath(candidate)
      if (roots.some(root => target === root || target.startsWith(root + sep))) return target
    }
    throw new Error('path is outside jurisdiction')
  }
  return roots
}

export function visitJurisdiction(config, args = {}) {
  const target = resolveJurisdiction(config, args.path)
  if (Array.isArray(target)) return target.join('\n')
  let stat
  try {
    stat = statSync(target)
  } catch {
    throw new Error('path does not exist')
  }
  if (stat.isDirectory()) {
    const entries = readdirSync(target, { withFileTypes: true })
      .slice(0, 200)
      .map(entry => `${entry.isDirectory() ? 'dir ' : 'file'} ${entry.name}`)
    return `${target}\n${entries.join('\n')}${entries.length === 200 ? '\n…' : ''}`
  }
  if (!stat.isFile()) throw new Error('path is not a regular file')
  const text = readFileSync(target, 'utf8')
  return `${target}\n${text.slice(0, 12000)}${text.length > 12000 ? '\n…（截断）' : ''}`
}

export async function readJurisdictionSession(ctx, config, sessionId) {
  const engine = ctx.get?.('sessionQuery')
  if (!engine?.readSession) throw new Error('sessionQuery 不可用')
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('sessionId is required')
  const snapshot = await engine.readSession(sessionId)
  const header = snapshot.session
  const roots = jurisdictionRoots(config)
  const cwd = realPath(header?.cwd)
  if (!roots.some(root => cwd === root || cwd.startsWith(root + sep))) {
    throw new Error('session is outside jurisdiction')
  }
  const lines = []
  for (const event of snapshot.events ?? []) {
    const message = captureMessage(event, sessionId)
    if (!message) continue
    const text = message.content?.[0]?.text
    if (text) lines.push(`[${message.role}] ${text}`)
    if (lines.join('\n').length > 12000) break
  }
  return `${sessionId} · ${header.cwd}\n\n${lines.join('\n\n').slice(0, 12000)}`
}

const RECENT_SKIP_DIRS = new Set([
  '.git', '.cache', '.venv', 'venv', 'node_modules', '__pycache__',
  'dist', 'build', 'target', '.next', '.turbo',
])

/** Recent files only: mtime descending, bounded recursive walk, no writes. */
export function recentJurisdiction(config, args = {}) {
  const resolved = resolveJurisdiction(config, args.path)
  let roots
  if (Array.isArray(resolved)) {
    roots = resolved
  } else {
    const stat = statSync(resolved)
    if (stat.isFile()) return `${resolved} · ${new Date(stat.mtimeMs).toISOString()}`
    roots = [resolved]
  }
  const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(200, Math.round(args.limit))) : 50
  const recursive = args.recursive !== false
  const cutoff = startOfLocalDay(config)
  const files = []
  let scanned = 0
  const walk = (directory, depth) => {
    if (scanned > 50_000) return
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (scanned > 50_000 || files.length >= 1000) return
      scanned += 1
      if (entry.isSymbolicLink()) continue
      const full = resolve(directory, entry.name)
      if (entry.isDirectory()) {
        if (recursive && depth < 6 && !RECENT_SKIP_DIRS.has(entry.name)) walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      try {
        const stat = statSync(full)
        if (stat.mtimeMs >= cutoff) files.push({ path: full, mtimeMs: stat.mtimeMs, size: stat.size })
      } catch {
        /* unreadable file */
      }
    }
  }
  for (const root of roots) walk(root, 0)
  files.sort((left, right) => right.mtimeMs - left.mtimeMs)
  const rows = files.slice(0, limit)
  if (rows.length === 0) return '今天还没有修改的文件。'
  return rows.map(file => {
    const relativePath = roots.map(root => relative(root, file.path))
      .filter(path => !path.startsWith('..') && !path.startsWith('/'))
      .sort((a, b) => a.length - b.length)[0] ?? file.path
    return `${relativePath} · ${new Date(file.mtimeMs).toISOString()} · ${file.size}B`
  }).join('\n')
}

/** Conversations whose cwd is inside the jurisdiction and that had activity today. */
export async function recentConversations(ctx, config, limit = 20) {
  const engine = ctx.get?.('sessionQuery')
  if (!engine?.filterSessions || !engine?.readSession) return []
  const roots = jurisdictionRoots(config)
  const dayStart = startOfLocalDay(config)
  let records
  try {
    records = await engine.filterSessions([])
  } catch {
    return []
  }
  const rows = []
  for (const record of records.slice(0, 500)) {
    const header = record.header
    if (header?.origin !== undefined) continue
    const cwd = realPath(header?.cwd)
    if (!roots.some(root => cwd === root || cwd.startsWith(root + sep))) continue
    let snapshot
    try {
      snapshot = await engine.readSession(header.id)
    } catch {
      continue
    }
    const events = snapshot.events ?? []
    const last = events.at(-1)
    if (!last || last.time < dayStart) continue
    let title = header.id
    let preview = ''
    for (const event of events) {
      if (event.type === 'session/title' && typeof event.data?.title === 'string') title = event.data.title
      const message = captureMessage(event, header.id)
      const text = message?.content?.[0]?.text
      if (text) preview = text.slice(0, 160)
    }
    rows.push({ id: header.id, title, time: last.time, preview })
  }
  rows.sort((left, right) => right.time - left.time)
  return rows.slice(0, limit)
}

