/**
 * 素材消费账本 state/material-consumption.json。
 *
 * 消费粒度是 (materialId, targetFile)：同一素材写进日记不代表 RECENT 已经用过。
 * 只有成功写出 artifact 才记账；失败阶段不消费素材。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage.js'

export const CONSUMPTION_FILE = 'state/material-consumption.json'

export function consumptionPath(config) {
  return resolve(config.taHome, CONSUMPTION_FILE)
}

export function emptyConsumption() {
  return { version: 1, materials: {} }
}

export function readConsumption(config) {
  try {
    const value = JSON.parse(readFileSync(consumptionPath(config), 'utf8'))
    if (!value || typeof value !== 'object' || !value.materials || typeof value.materials !== 'object') {
      return emptyConsumption()
    }
    return { version: 1, materials: value.materials }
  } catch {
    return emptyConsumption()
  }
}

export function writeConsumption(config, ledger) {
  writeAtomic(consumptionPath(config), JSON.stringify(ledger, null, 2) + '\n')
  return ledger
}

export function consumedTargets(ledger, materialId) {
  const entry = ledger?.materials?.[materialId]
  if (!entry || typeof entry !== 'object' || !entry.artifacts) return []
  return Object.keys(entry.artifacts)
}

export function isConsumedFor(ledger, materialId, target) {
  return consumedTargets(ledger, materialId).includes(target)
}

/** 记录一次成功消费；返回账本条目。 */
export function markConsumed(ledger, materialId, target, {
  runId, at = new Date().toISOString(), sourceHash,
} = {}) {
  if (typeof materialId !== 'string' || !materialId) throw new Error('materialId is required')
  if (typeof target !== 'string' || !target) throw new Error('target is required')
  const materials = ledger.materials ??= {}
  const entry = materials[materialId] ??= { firstRun: null, lastRun: null, lastSeenAt: null, artifacts: {} }
  entry.firstRun ??= runId ?? null
  entry.lastRun = runId ?? entry.lastRun ?? null
  entry.lastSeenAt = at
  entry.artifacts ??= {}
  entry.artifacts[target] = {
    runId: runId ?? null,
    at,
    ...(sourceHash ? { sourceHash } : {}),
  }
  return entry
}

/** 素材在消费账本里出现过一次即刷新 lastSeenAt；供收集阶段标记候选使用。 */
export function touchSeen(ledger, materialId, at = new Date().toISOString()) {
  if (typeof materialId !== 'string' || !materialId) return null
  const materials = ledger.materials ??= {}
  const entry = materials[materialId] ??= { firstRun: null, lastRun: null, lastSeenAt: null, artifacts: {} }
  entry.lastSeenAt = at
  return entry
}

/**
 * 180 天未再出现的素材可以清理。设计上先保留，只提供能力，不自动调用。
 */
export function pruneConsumption(ledger, { nowMs = Date.now(), maxAgeDays = 180 } = {}) {
  const cutoff = nowMs - maxAgeDays * 24 * 60 * 60 * 1000
  const removed = []
  for (const [materialId, entry] of Object.entries(ledger.materials ?? {})) {
    const seen = Date.parse(entry?.lastSeenAt ?? '')
    if (Number.isFinite(seen) && seen < cutoff) {
      delete ledger.materials[materialId]
      removed.push(materialId)
    }
  }
  return removed
}
