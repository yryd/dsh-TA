import {
  accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { writeAtomic } from '../storage/index.js'
import { badRequest } from './errors.js'
import {
  DEFAULT_SOUL_TEMPLATE, DEFAULT_USER_TEMPLATE, HOME_MARKER, HOME_MARKER_VERSION,
  REQUIRED_DIRS,
} from './defaults.js'

const SYSTEM_DIRS = ['/', '/home', '/tmp', '/var', '/usr', '/etc', '/opt', '/root', '/bin', '/sbin', '/lib']

export function expandUserPath(raw) {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  if (!value) return ''
  const home = process.env.HOME || homedir()
  if (value === '~') return home
  if (value.startsWith('~/')) return resolve(home, value.slice(2))
  return isAbsolute(value) ? resolve(value) : ''
}

/**
 * Resolve symlinks for the deepest existing ancestor, then append the missing
 * tail. This keeps comparisons meaningful before a home directory exists.
 */
export function physicalPath(value) {
  let current = resolve(String(value ?? ''))
  const tail = []
  for (let depth = 0; depth < 64; depth += 1) {
    try {
      const real = realpathSync.native(current)
      return tail.length === 0 ? real : resolve(real, ...tail.reverse())
    } catch {
      const parent = dirname(current)
      if (parent === current) return resolve(String(value ?? ''))
      tail.push(basename(current))
      current = parent
    }
  }
  return resolve(String(value ?? ''))
}

export function isSameOrInside(parent, child) {
  const base = physicalPath(parent)
  const target = physicalPath(child)
  return target === base || target.startsWith(base + sep)
}

function nearestExistingAncestor(path) {
  let current = path
  for (let depth = 0; depth < 64; depth += 1) {
    if (existsSync(current)) return current
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }
  return dirname(path)
}

function assertWritableAncestor(path) {
  const ancestor = nearestExistingAncestor(path)
  let stat
  try {
    stat = statSync(ancestor)
  } catch {
    throw badRequest('HOME_PATH_UNWRITABLE', '找不到可写的上级目录')
  }
  if (!stat.isDirectory()) throw badRequest('HOME_PATH_NOT_DIRECTORY', '上级路径不是目录')
  try {
    accessSync(ancestor, constants.W_OK)
  } catch {
    throw badRequest('HOME_PATH_UNWRITABLE', '上级目录不可写，请换一个路径')
  }
}

/** Validate a path a user may adopt as TA_HOME (creation may be pending). */
export function validateHomePath(raw) {
  const expanded = expandUserPath(raw)
  if (!expanded) {
    throw badRequest('HOME_PATH_INVALID', '请填写绝对路径，例如 ~/TATA/home')
  }
  const normalized = resolve(expanded)
  if (normalized === parse(normalized).root) {
    throw badRequest('HOME_PATH_FORBIDDEN', '不能把文件系统根目录作为 TA 的家')
  }
  const userHome = physicalPath(process.env.HOME || homedir())
  if (physicalPath(normalized) === userHome) {
    throw badRequest('HOME_PATH_FORBIDDEN', '不能把用户主目录本身作为 TA 的家')
  }
  if (existsSync(normalized)) {
    let stat
    try {
      stat = statSync(normalized)
    } catch {
      throw badRequest('HOME_PATH_INVALID', '无法读取这个路径')
    }
    if (!stat.isDirectory()) {
      throw badRequest('HOME_PATH_NOT_DIRECTORY', '这个路径已经存在，而且不是目录')
    }
  }
  assertWritableAncestor(normalized)
  return { path: normalized, physical: physicalPath(normalized) }
}

/** Validate the destination of a reincarnation. */
export function validateNewHome(oldHome, raw) {
  const next = validateHomePath(raw)
  const oldPhysical = physicalPath(oldHome)
  const newPhysical = physicalPath(next.path)
  if (newPhysical === oldPhysical) {
    throw badRequest('NEW_HOME_SAME', '新家不能和旧家是同一个目录')
  }
  if (newPhysical.startsWith(oldPhysical + sep)) {
    throw badRequest('NEW_HOME_INSIDE_OLD', '新家不能在旧家内部')
  }
  if (oldPhysical.startsWith(newPhysical + sep)) {
    throw badRequest('NEW_HOME_ANCESTOR', '新家不能是旧家的上级目录')
  }
  let existed = false
  if (existsSync(next.path)) {
    existed = true
    let entries = []
    try {
      entries = readdirSync(next.path)
    } catch {
      throw badRequest('NEW_HOME_UNREADABLE', '无法读取新家路径')
    }
    if (entries.length > 0) {
      throw badRequest('NEW_HOME_NOT_EMPTY', '新家的目录必须为空，或尚未创建')
    }
  }
  return { ...next, existed }
}

/** @returns {{ exists: boolean, valid: boolean, version?: number, createdAt?: string }} */
export function readHomeMarker(home) {
  const target = join(home, HOME_MARKER)
  if (!existsSync(target)) return { exists: false, valid: false }
  try {
    const value = JSON.parse(readFileSync(target, 'utf8'))
    const valid = Boolean(value)
      && typeof value === 'object'
      && value.version === HOME_MARKER_VERSION
      && typeof value.createdAt === 'string'
    return { exists: true, valid, version: value?.version, createdAt: value?.createdAt }
  } catch {
    return { exists: true, valid: false }
  }
}

/**
 * Write the marker unless a valid one already exists. Returns whether this call
 * wrote it. A damaged marker is only replaced when `repair` is explicitly set;
 * the damaged file is renamed beside it rather than deleted.
 */
export function writeHomeMarker(home, meta = {}, { repair = false } = {}) {
  const existing = readHomeMarker(home)
  if (existing.exists && existing.valid) return false
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (existing.exists) {
    if (!repair) return false
    const damaged = join(home, `${HOME_MARKER}.broken-${Date.now()}`)
    try {
      renameSync(join(home, HOME_MARKER), damaged)
    } catch {
      return false
    }
  }
  writeAtomic(join(home, HOME_MARKER), JSON.stringify({
    version: HOME_MARKER_VERSION,
    createdAt: new Date().toISOString(),
    kind: 'ta-home',
    ...meta,
  }, null, 2) + '\n')
  return true
}

/**
 * Create the standard structure in an empty directory, or adopt an existing
 * directory without overwriting any file that is already there.
 */
export function ensureHome(home) {
  const { path } = validateHomePath(home)
  const existed = existsSync(path)
  const adopted = existed && readdirSync(path).length > 0
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const createdDirs = []
  for (const name of REQUIRED_DIRS) {
    const directory = join(path, name)
    if (!existsSync(directory)) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      createdDirs.push(name)
    }
  }
  const createdFiles = []
  const soul = join(path, 'SOUL.md')
  if (!existsSync(soul)) {
    writeAtomic(soul, DEFAULT_SOUL_TEMPLATE)
    createdFiles.push('SOUL.md')
  }
  // 0.4：用户模型在 认识/USER.md，不再创建根 USER.md；RECENT 与 self/ME 由首次维护生成。
  const user = join(path, '认识/USER.md')
  if (!existsSync(user)) {
    writeAtomic(user, DEFAULT_USER_TEMPLATE)
    createdFiles.push('认识/USER.md')
  }
  const markerBefore = readHomeMarker(path)
  const marked = writeHomeMarker(path, {}, { repair: true })
  return {
    path,
    created: !existed,
    adopted,
    marked,
    repairedMarker: markerBefore.exists && !markerBefore.valid && marked,
    createdDirs,
    createdFiles,
  }
}

export function isTaHome(home) {
  try {
    if (!statSync(home).isDirectory()) return false
  } catch {
    return false
  }
  return readHomeMarker(home).valid
}

function protectedPaths(ctx, extra) {
  const userHome = physicalPath(process.env.HOME || homedir())
  const cwd = physicalPath(process.cwd())
  const values = [...SYSTEM_DIRS, process.env.HOME || homedir()].map(value => ({
    raw: value,
    physical: physicalPath(value),
    inside: false,
    allowSelf: false,
  }))
  // DSH 常从 HOME 启动；此时 cwd 内部就是默认 TA 家所在位置，不能拒绝。
  values.push({ raw: process.cwd(), physical: cwd, inside: cwd !== userHome, allowSelf: false })
  for (const key of ['DSH_PROFILE_DIR', 'DSH_INSTALL_DIR', 'DSH_HOME']) {
    if (process.env[key]) {
      values.push({
        raw: process.env[key],
        physical: physicalPath(process.env[key]),
        inside: true,
        allowSelf: false,
      })
    }
  }
  try {
    const workspaces = ctx?.get?.('workspaceRegistry')?.list?.()
    for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
      if (typeof workspace?.path === 'string' && workspace.path) {
        // TA 的家本来就会被注册成工作区（“去找TA”/自动注册），所以
        // 工作区根只在它是 TA 家的上级目录时保护；与旧家本身相等时允许删除。
        values.push({
          raw: workspace.path,
          physical: physicalPath(workspace.path),
          inside: false,
          allowSelf: true,
        })
      }
    }
  } catch {
    /* workspace registry is optional; the static guards still apply */
  }
  for (const value of extra ?? []) {
    if (typeof value === 'string' && value) {
      values.push({ raw: value, physical: physicalPath(value), inside: true, allowSelf: false })
    }
  }
  return values
}

/**
 * Validate that a home may be deleted. Requires a valid marker and refuses
 * protected directories, ancestors of protected directories, and locations
 * inside the current project or DSH profile.
 */
export function assertDestroyableHome(home, { ctx, extraProtected } = {}) {
  const { path } = validateHomePath(home)
  const marker = readHomeMarker(path)
  if (!marker.exists) {
    throw badRequest('HOME_NOT_MARKED', '这个目录没有 .ta-home 标记，不是 TA 的家')
  }
  if (!marker.valid) {
    throw badRequest('HOME_MARKER_INVALID', '.ta-home 标记已损坏，拒绝删除')
  }
  const target = physicalPath(path)
  const candidates = protectedPaths(ctx, extraProtected)
  for (const candidate of candidates) {
    if (!candidate.physical) continue
    if (target === candidate.physical) {
      if (candidate.allowSelf) continue
      throw badRequest('HOME_PROTECTED', `拒绝删除受保护目录：${candidate.raw}`)
    }
    if (candidate.physical.startsWith(target + sep)) {
      throw badRequest('HOME_CONTAINS_PROTECTED', `目录包含受保护路径：${candidate.raw}`)
    }
    if (candidate.inside && target.startsWith(candidate.physical + sep)) {
      throw badRequest('HOME_INSIDE_PROTECTED', `拒绝删除受保护目录内部的路径：${candidate.raw}`)
    }
  }
  for (const key of ['DSH_PROFILE_DIR', 'DSH_INSTALL_DIR']) {
    if (!process.env[key]) continue
    const protectedRoot = physicalPath(process.env[key])
    if (target.startsWith(protectedRoot + sep)) {
      throw badRequest('HOME_INSIDE_DSH', '拒绝删除 DSH 安装目录或 profile 内部的路径')
    }
  }
  return target
}
