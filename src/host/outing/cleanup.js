/**
 * 02:00 清理：只删除“更早日期 + 当天日记已存在”的 outings/*.md。
 * 维护锁存在时不动文件；history 不受影响。
 */

import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { todayText } from '../storage/index.js'
import { readMaintenanceLock } from '../maintenance/lock.js'

export function cleanupOutings(config) {
  if (readMaintenanceLock(config)) return 0
  const today = todayText(config)
  const directory = resolve(config.taHome, 'outings')
  let names
  try {
    names = readdirSync(directory)
  } catch {
    return 0
  }
  let removed = 0
  for (const name of names) {
    if (!/^\d{4}-\d{2}-\d{2}-.*\.md$/.test(name)) continue
    const date = name.slice(0, 10)
    if (date >= today) continue
    try {
      readFileSync(resolve(config.taHome, `diary/${date}.md`), 'utf8')
    } catch {
      continue
    }
    try {
      unlinkSync(resolve(directory, name))
      removed += 1
    } catch {
      /* leave the file for the next cleanup */
    }
  }
  return removed
}
