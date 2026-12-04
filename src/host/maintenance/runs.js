/**
 * 运行账本 state/runs.jsonl：每次维护一行，保留最近 400 行。
 * 读-改-写时只保留尾部，失败不破坏原文件。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage/index.js'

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
