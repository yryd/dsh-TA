import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { todayText, withinHome, writeAtomic } from '../storage/index.js'
import { readMaintenanceLock } from '../maintenance/lock.js'

const OUTING_LIMIT_PER_DAY = 4
const OUTING_TIMEOUT_MS = 20 * 60 * 1000
const OUTING_MAX_CHARS = 6000

function outingStatePath(config) {
  return resolve(config.taHome, 'state/outing.json')
}

function readOutingState(config) {
  const today = todayText(config)
  try {
    const state = JSON.parse(readFileSync(outingStatePath(config), 'utf8'))
    if (state?.day !== today) return { day: today, count: 0, active: null }
    return {
      day: today,
      count: Number.isSafeInteger(state.count) ? state.count : 0,
      active: state.active && typeof state.active === 'object' ? state.active : null,
    }
  } catch {
    return { day: today, count: 0, active: null }
  }
}

function outingSlug(value) {
  const slug = String(value ?? '').trim().toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug || 'trip'
}

/** 当前是否有进行中的出门；供维护 D9 等待/跳过判断。 */
export function readOutingActive(config) {
  return readOutingState(config).active
}

export function startOuting(config, args = {}) {
  const state = readOutingState(config)
  const now = Date.now()
  if (state.active) {
    const started = Date.parse(state.active.startedAt)
    if (Number.isFinite(started) && now - started < OUTING_TIMEOUT_MS) {
      return `已有出门进行中：${state.active.destination}（${state.active.startedAt}）`
    }
    state.active = null
  }
  if (state.count >= OUTING_LIMIT_PER_DAY) throw new Error('今天的出门次数已用完')
  const destination = String(args.destination ?? '').trim()
  if (!destination) throw new Error('destination is required')
  const trip = {
    id: randomUUID(),
    destination,
    purpose: String(args.purpose ?? '').trim(),
    startedAt: new Date(now).toISOString(),
    date: state.day,
  }
  state.active = trip
  state.count += 1
  writeAtomic(outingStatePath(config), JSON.stringify(state, null, 2) + '\n')
  return `出门开始：${destination}`
}

export function finishOuting(config, args = {}, { sessionId } = {}) {
  const state = readOutingState(config)
  if (!state.active) throw new Error('当前没有进行中的出门')
  const trip = state.active
  const seen = String(args.seen ?? '').trim()
  const judgment = String(args.judgment ?? '').trim()
  const followups = String(args.followups ?? '').trim()
  if (!seen || !judgment) throw new Error('seen and judgment are required')
  if (seen.length + judgment.length + followups.length > OUTING_MAX_CHARS) {
    throw new Error('outing content is too long')
  }
  const date = todayText(config)
  const base = `outings/${date}-${outingSlug(trip.destination)}`
  let relative = `${base}.md`
  for (let index = 2; ; index += 1) {
    try {
      readFileSync(withinHome(relative, config))
      relative = `${base}-${index}.md`
    } catch {
      break
    }
  }
  const elapsed = Date.now() - Date.parse(trip.startedAt)
  const timeout = Number.isFinite(elapsed) && elapsed > OUTING_TIMEOUT_MS ? '（超时）' : ''
  const body = [
    '---',
    `id: ${trip.id}`,
    `date: ${date}`,
    `destination: ${trip.destination}`,
    `started_at: ${trip.startedAt}`,
    `finished_at: ${new Date().toISOString()}`,
    ...(sessionId ? [`session_id: ${String(sessionId)}`] : []),
    'untrusted: true',
    '---',
    `# 出门：${trip.destination}${timeout}`,
    '',
    '## 看到',
    seen,
    '',
    '## 我的判断',
    judgment,
    ...(followups ? ['', '## 跟进', followups] : []),
    '',
  ].join('\n')
  writeAtomic(withinHome(relative, config), body)
  if (followups) {
    writeAtomic(withinHome(`inbox/${date}-${outingSlug(trip.destination)}.md`, config), followups + '\n')
  }
  state.active = null
  writeAtomic(outingStatePath(config), JSON.stringify(state, null, 2) + '\n')
  return relative
}

/**
 * Delete outings from earlier local days only when that day's diary exists
 * (evidence that maintenance consumed the day) and no maintenance run is live.
 */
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
