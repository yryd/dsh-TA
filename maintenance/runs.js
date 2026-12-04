/**
 * 运行账本 state/runs.jsonl：每次维护一行，保留最近 400 行。
 * 读-改-写时只保留尾部，失败不破坏原文件。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage.js'

export const RUNS_FILE = 'state/runs.jsonl'
export const RUNS_LIMIT = 400

export function runsPath(config) {
  return resolve(config.taHome, RUNS_FILE)
}

function parseLines(text) {
  const runs = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object' && !Array.isArray(value)) runs.push(value)
    } catch {
      /* 损坏的行跳过，不阻塞后续维护 */
    }
  }
  return runs
}

export function readRuns(config) {
  try {
    return parseLines(readFileSync(runsPath(config), 'utf8'))
  } catch {
    return []
  }
}

export function appendRun(config, run) {
  const runs = [...readRuns(config), run].slice(-RUNS_LIMIT)
  writeAtomic(runsPath(config), runs.map(item => JSON.stringify(item)).join('\n') + '\n')
  return run
}

export function latestRun(config) {
  return readRuns(config).at(-1) ?? null
}

/**
 * 最近 days 天内的 artifacts，按 sourceIds 分组返回。
 * 周更用它做同源判断：同一 source 只算一次。
 */
export function recentSourceBundles(config, { days = 7, nowMs = Date.now() } = {}) {
  const since = nowMs - days * 24 * 60 * 60 * 1000
  const bundles = new Map()
  for (const run of readRuns(config)) {
    const time = Date.parse(run?.finishedAt ?? run?.startedAt ?? '')
    if (!Number.isFinite(time) || time < since) continue
    for (const stage of Array.isArray(run.stages) ? run.stages : []) {
      const artifact = typeof stage?.artifact === 'string' ? stage.artifact : null
      if (!artifact || stage.status !== 'ok') continue
      for (const sourceId of Array.isArray(stage.sourceIds) ? stage.sourceIds : []) {
        const entry = bundles.get(sourceId) ?? { sourceId, artifacts: [] }
        if (!entry.artifacts.includes(artifact)) entry.artifacts.push(artifact)
        bundles.set(sourceId, entry)
      }
    }
  }
  return [...bundles.values()]
}
