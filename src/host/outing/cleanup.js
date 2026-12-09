/**
 * 02:00 清理：只删除“更早日期 + 该出门素材已被回顾消费”的 outings/*.md。
 * 未消费、被素材预算裁掉、缺少可靠 id 或无法确认的原文一律保留。
 * 维护锁存在时不动文件；history 不受影响。
 */

import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { sha256Revision, todayText } from '../storage/index.js'
import { readMaintenanceLock } from '../maintenance/lock.js'
import { hasVerifiedConsumption, readConsumption } from '../maintenance/consumption.js'

function outingMaterialId(text, relative) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  const rawId = /^id:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim() ?? ''
  const id = rawId.replace(/^["']|["']$/g, '')
  if (id) return id.startsWith('outing:') ? id : `outing:${id}`
  // 与 collectOutingMaterials 的 fileMaterial 回退 id 保持一致。
  return `file:${relative}@${sha256Revision(String(text).trim())}`
}

export function cleanupOutings(config) {
  if (readMaintenanceLock(config)) return 0
  const today = todayText(config)
  const directory = resolve(config.taHome, 'outings')
  const consumption = readConsumption(config)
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
    const relative = `outings/${name}`
    let text
    try {
      text = readFileSync(resolve(config.taHome, relative), 'utf8')
    } catch {
      continue
    }
    const materialId = outingMaterialId(text, relative)
    // 只有请求边界确认过素材真的进入过模型请求，才允许删除原文。
    // 旧账本条目没有 verified 标记，无法确认来源，一律保留。
    if (!hasVerifiedConsumption(consumption, materialId)) continue
    try {
      unlinkSync(resolve(directory, name))
      removed += 1
    } catch {
      /* leave the file for the next cleanup */
    }
  }
  return removed
}
