/**
 * 删除薄触发维护会话：日志、投影缓存、rewind、工作区成员、归档、置顶、live store。
 *
 * 参考社区实现（dsh-session-ops / dsh-forget-session）的顺序：
 *   1. 先摘工作区成员关系；
 *   2. 再移除 live session；
 *   3. 再清归档/置顶（顺序反了会留归档 id）；
 *   4. 最后删磁盘，并在短延迟后复查晚到写入。
 * 没有官方删除 API，live detach 走 sessions.store 的内部通道；不可用时不删文件，
 * 改为归档 + 清理队列，等下次插件启动（会话已冷）再删。
 */
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { realPath, writeAtomic } from '../storage/index.js'
import { latestCompletion } from './completions.js'

export const CLEANUP_QUEUE_FILE = 'state/maintenance-session-cleanup.json'
function lateWriteWaitMs() {
  return Number(process.env.DSH_TA_CLEANUP_WAIT_MS ?? 1500)
}

function dshHome() {
  const raw = process.env.DSH_HOME
  return raw && raw.trim() ? resolve(raw.trim()) : join(homedir(), '.dsh')
}

export function cleanupQueuePath(config) {
  return resolve(config.taHome, CLEANUP_QUEUE_FILE)
}

export function readCleanupQueue(config) {
  try {
    const value = JSON.parse(readFileSync(cleanupQueuePath(config), 'utf8'))
    if (!Array.isArray(value)) return []
    return value.filter(item => typeof item === 'string' && item)
  } catch {
    return []
  }
}

export function enqueueCleanup(config, sessionId) {
  const id = String(sessionId ?? '')
  if (!id) return []
  const queue = readCleanupQueue(config)
  if (!queue.includes(id)) queue.push(id)
  writeAtomic(cleanupQueuePath(config), JSON.stringify(queue) + '\n')
  return queue
}

export function dequeueCleanup(config, sessionId) {
  const id = String(sessionId ?? '')
  const queue = readCleanupQueue(config).filter(item => item !== id)
  writeAtomic(cleanupQueuePath(config), JSON.stringify(queue) + '\n')
  return queue
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

function tryRemove(path) {
  try {
    rmSync(path, { recursive: true, force: true })
    return true
  } catch {
    return false
  }
}

function pruneEmpty(dir) {
  try {
    if (existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dir).length === 0) {
      rmSync(dir, { recursive: true, force: true })
    }
  } catch {
    /* 清不掉就留着 */
  }
}

function findLogDir(sessionId) {
  const sessionsRoot = join(dshHome(), 'sessions')
  let projects = []
  try {
    projects = readdirSync(sessionsRoot)
  } catch {
    return null
  }
  for (const project of projects) {
    const candidate = join(sessionsRoot, project, sessionId)
    if (existsSync(candidate)) return candidate
  }
  return null
}

async function logDirOf(ctx, sessionId) {
  try {
    const persistence = ctx.get?.('sessionPersistence')
    if (persistence?.stat) {
      const stat = await persistence.stat(sessionId)
      const path = stat?.location?.path
      if (typeof path === 'string' && path) return dirname(path)
    }
  } catch {
    /* fall through to a disk scan */
  }
  return findLogDir(sessionId)
}

function projectDirOf(logDir) {
  return logDir ? dirname(logDir) : null
}

function maintenanceHeader(header, config) {
  try {
    return header?.agentPreset === 'ta-maintenance'
      && typeof header?.cwd === 'string'
      && realPath(header.cwd) === realPath(config.taHome)
  } catch {
    return false
  }
}

/** 该会话是否是可删除的维护会话（身份 + 成功完成记录）。 */
export function isDeletableMaintenanceSession(ctx, session, config) {
  const header = session?.header
  if (!maintenanceHeader(header, config)) return false
  const completion = latestCompletion(config, session?.id)
  return completion?.success === true
}

/**
 * 删除一个维护会话。成功返回 { status:'deleted' }；不能安全删除时保留现场并排队。
 */
export async function cleanupSession({ ctx, config, sessionId, logger } = {}) {
  const id = String(sessionId ?? '')
  if (!id) return { status: 'skipped', reason: 'missing-session-id' }
  const registry = ctx.get?.('workspaceRegistry')
  const sessions = ctx.get?.('sessions')

  // 1) 先摘工作区成员关系；失败就不删文件，避免磁盘与内存脱节。
  if (registry?.list) {
    try {
      for (const workspace of registry.list()) {
        let ids = []
        try {
          ids = Array.from(workspace.sessionIds ?? [])
        } catch {
          ids = []
        }
        if (!ids.includes(id)) continue
        await workspace.detachSession(id)
      }
    } catch (error) {
      enqueueCleanup(config, id)
      return { status: 'pending', reason: `workspace-detach: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  // 2) 移除 live session；没有内部 detach 时归档并排队，等冷清理。
  let live = false
  try {
    const entry = sessions?.store?.get?.(id)
    if (entry && typeof entry.detach === 'function') {
      entry.detach()
      live = true
    } else if (sessions?.get?.(id) !== undefined) {
      live = true
    }
  } catch (error) {
    enqueueCleanup(config, id)
    return { status: 'pending', reason: `live-detach: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (live && sessions?.get?.(id) !== undefined) {
    try {
      await registry?.archiveSession?.(id, { stopActivity: true })
    } catch {
      /* archive is best effort before queuing */
    }
    enqueueCleanup(config, id)
    return { status: 'pending', reason: 'live-session-not-detached' }
  }

  // 3) 归档/置顶移除放在 live 移除之后，避免归档仍被后续写入保留。
  try {
    await registry?.unarchiveSession?.(id)
    await registry?.unpinSession?.(id)
  } catch (error) {
    enqueueCleanup(config, id)
    return { status: 'pending', reason: `archive-clean: ${error instanceof Error ? error.message : String(error)}` }
  }

  // 4) 删磁盘；状态查询可能已经拿不到 log 路径，退化为扫描。
  const logDir = await logDirOf(ctx, id)
  const projectDir = projectDirOf(logDir)
  const projCache = join(dshHome(), 'storages', 'session_projcache', 'sessions', `${id}.json`)
  const rewindDir = join(dshHome(), 'rewind-snapshots', id)
  const deleted = {
    log: logDir ? tryRemove(logDir) : true,
    projCache: tryRemove(projCache),
    rewind: tryRemove(rewindDir),
  }

  // 5) 晚到写入守卫：会话死后缓存/日志可能被异步写回一次。
  await sleep(lateWriteWaitMs())
  const late = {
    log: Boolean(logDir && existsSync(logDir)),
    projCache: existsSync(projCache),
    rewind: existsSync(rewindDir),
  }
  if (late.log) tryRemove(logDir)
  if (late.projCache) tryRemove(projCache)
  if (late.rewind) tryRemove(rewindDir)
  if (projectDir) pruneEmpty(projectDir)
  if (logDir) pruneEmpty(dirname(logDir))

  // 6) 让派生查询索引在下次读取时收敛（索引本身是 disposable 的）。
  try {
    await ctx.get?.('sessionQuery')?.filterSessions?.([{ kind: 'cwd', values: [config.taHome] }])
  } catch {
    /* 索引是派生数据，失败不影响删除 */
  }

  dequeueCleanup(config, id)
  logger?.info?.(`[dsh-ta] maintenance session removed: ${id}`)
  return {
    status: 'deleted',
    sessionId: id,
    logDir,
    deleted,
    lateResurrection: late.log || late.projCache || late.rewind,
  }
}

/** 处理清理队列（插件启动时调用；此时会话通常已是冷的）。 */
export async function processCleanupQueue({ ctx, config, logger } = {}) {
  const queue = readCleanupQueue(config)
  const results = []
  for (const id of queue) {
    try {
      results.push(await cleanupSession({ ctx, config, sessionId: id, logger }))
    } catch (error) {
      results.push({ status: 'pending', sessionId: id, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

/** 启动恢复：找出已成功完成但没被删掉的维护会话并清理。 */
export async function recoverMaintenanceSessions({ ctx, config, logger } = {}) {
  const results = []
  const headers = []
  // 优先直接读持久化列表，避免启动早期 sessionQuery 还没就绪。
  try {
    const persistence = ctx.get?.('sessionPersistence')
    if (persistence?.list) {
      const entries = await persistence.list()
      for (const entry of entries ?? []) {
        const header = entry?.header ?? entry
        if (header?.id) headers.push(header)
      }
    }
  } catch {
    /* fall through to query */
  }
  if (headers.length === 0) {
    try {
      const records = await ctx.get?.('sessionQuery')?.filterSessions?.([{ kind: 'cwd', values: [config.taHome] }]) ?? []
      for (const record of records) headers.push(record?.header)
    } catch {
      return results
    }
  }
  const seen = new Set()
  for (const header of headers) {
    const id = header?.id
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (!maintenanceHeader(header, config)) continue
    if (latestCompletion(config, id)?.success !== true) continue
    if (ctx.get?.('sessions')?.get?.(id) !== undefined) continue
    try {
      results.push(await cleanupSession({ ctx, config, sessionId: id, logger }))
    } catch (error) {
      results.push({ status: 'pending', sessionId: id, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}
