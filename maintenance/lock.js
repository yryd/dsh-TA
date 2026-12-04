/**
 * 维护互斥锁：openSync(path, 'wx') 原子创建。
 *
 * 陈旧锁判定：pid 不存在（ESRCH）、锁内容损坏、或开始时间超过 2 小时。
 * EPERM 表示进程存在但不可发信号，按存活处理，不能误删。
 */

import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'

export const LOCK_FILE = 'state/maintenance.lock'
export const LOCK_STALE_MS = 2 * 60 * 60 * 1000

export function maintenanceLockPath(config) {
  return resolve(config.taHome, LOCK_FILE)
}

export function readMaintenanceLock(config) {
  try {
    const value = JSON.parse(readFileSync(maintenanceLockPath(config), 'utf8'))
    if (!value || typeof value !== 'object') return null
    return value
  } catch {
    return null
  }
}

function pidAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // ESRCH: 进程不存在；EPERM: 进程存在但当前用户不能发信号。
    return error?.code !== 'ESRCH'
  }
}

function staleReason(lock, nowMs) {
  if (!lock) return 'unreadable'
  if (lock.pid === process.pid) return null
  if (!pidAlive(lock.pid)) return 'pid-dead'
  const started = Date.parse(lock.startedAt ?? '')
  if (!Number.isFinite(started)) return 'invalid-started-at'
  if (nowMs - started > LOCK_STALE_MS) return 'too-old'
  return null
}

function writeLockFile(config, payload) {
  const fd = openSync(maintenanceLockPath(config), 'wx', 0o600)
  try {
    writeSync(fd, JSON.stringify(payload) + '\n')
  } finally {
    closeSync(fd)
  }
}

function removeLockFile(config) {
  try {
    unlinkSync(maintenanceLockPath(config))
  } catch {
    /* already gone */
  }
}

/**
 * 尝试获取维护锁。
 * 返回 { acquired, lock, staleRemoved, reason }，不抛错。
 */
export function acquireMaintenanceLock(config, {
  runId, runDate, nowMs = Date.now(), home = config.taHome,
} = {}) {
  const payload = {
    pid: process.pid,
    runId,
    runDate,
    home,
    startedAt: new Date(nowMs).toISOString(),
  }
  try {
    writeLockFile(config, payload)
    return { acquired: true, lock: payload, staleRemoved: false }
  } catch (error) {
    if (error?.code !== 'EEXIST') return { acquired: false, reason: `open-${error?.code ?? 'failed'}` }
  }
  const existing = readMaintenanceLock(config)
  const stale = staleReason(existing, nowMs)
  if (!stale) return { acquired: false, lock: existing, staleRemoved: false, reason: 'held' }
  removeLockFile(config)
  try {
    writeLockFile(config, payload)
    return { acquired: true, lock: payload, staleRemoved: true, stale, reason: 'stale-recovered' }
  } catch {
    return { acquired: false, lock: readMaintenanceLock(config), staleRemoved: true, reason: 'race' }
  }
}

/** 只释放自己的锁：runId 不一致时保持原锁。 */
export function releaseMaintenanceLock(config, runId) {
  const existing = readMaintenanceLock(config)
  if (!existing) return true
  if (existing.runId !== runId) return false
  removeLockFile(config)
  return true
}
