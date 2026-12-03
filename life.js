import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { todayText, withinHome, writeAtomic } from './storage.js'

export function readNoteLines(config) {
  try {
    return readFileSync(withinHome('notes/note.md', config), 'utf8').split(/\r?\n/).filter(Boolean)
  } catch {
    return []
  }
}

export function addNote(config, text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!line) throw new Error('text is required')
  const lines = [...readNoteLines(config), line].slice(-80)
  writeAtomic(withinHome('notes/note.md', config), lines.join('\n') + '\n')
  return `notes/note.md (${lines.length}/80)`
}

export function reviewLockPath(config) {
  return resolve(config.taHome, 'state/review.lock')
}

export function acquireReviewLock(config, sessionId) {
  const path = reviewLockPath(config)
  try {
    const existing = JSON.parse(readFileSync(path, 'utf8'))
    if (existing?.pid === process.pid && existing?.sessionId !== String(sessionId)) return false
    if (existing?.pid !== process.pid && Number.isSafeInteger(existing?.pid)) {
      try {
        process.kill(existing.pid, 0)
        return false
      } catch {
        /* stale */
      }
    }
  } catch {
    /* no lock */
  }
  try {
    writeAtomic(path, JSON.stringify({
      pid: process.pid,
      sessionId: String(sessionId),
      startedAt: new Date().toISOString(),
    }) + '\n')
    return true
  } catch {
    return false
  }
}

export function releaseReviewLock(config, sessionId) {
  try {
    const path = reviewLockPath(config)
    const existing = JSON.parse(readFileSync(path, 'utf8'))
    if (existing?.pid === process.pid && existing?.sessionId === String(sessionId)) unlinkSync(path)
  } catch {
    /* no lock */
  }
}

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

export function finishOuting(config, args = {}) {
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
    `date: ${date}`,
    `destination: ${trip.destination}`,
    `started_at: ${trip.startedAt}`,
    `finished_at: ${new Date().toISOString()}`,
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
 * (evidence that the review actually consumed the day) and no review is live.
 */
export function cleanupOutings(config) {
  try {
    readFileSync(reviewLockPath(config), 'utf8')
    return 0
  } catch {
    /* no active review lock */
  }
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

const MOOD_DEFAULT = {
  mood: '平静',
  energy: 0.6,
  attention: 0.6,
  baseline: { mood: '平静', energy: 0.6, attention: 0.6 },
}

function moodPath(config) {
  return resolve(config.taHome, 'state/mood.json')
}

function moodNumber(value, fallback) {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback
}

/** Read-only decay toward baseline; no file side effect. */
export function readMood(config) {
  let stored
  try {
    stored = JSON.parse(readFileSync(moodPath(config), 'utf8'))
  } catch {
    stored = {}
  }
  const baseline = {
    mood: typeof stored?.baseline?.mood === 'string' ? stored.baseline.mood : MOOD_DEFAULT.baseline.mood,
    energy: moodNumber(stored?.baseline?.energy, MOOD_DEFAULT.baseline.energy),
    attention: moodNumber(stored?.baseline?.attention, MOOD_DEFAULT.baseline.attention),
  }
  const updated = Date.parse(stored?.updatedAt ?? '')
  const hours = Number.isFinite(updated) ? Math.max(0, (Date.now() - updated) / 3_600_000) : 24
  const decay = Math.exp(-hours / 8)
  return {
    mood: hours > 12 ? baseline.mood : (typeof stored.mood === 'string' ? stored.mood : baseline.mood),
    energy: baseline.energy + (moodNumber(stored?.energy, baseline.energy) - baseline.energy) * decay,
    attention: baseline.attention + (moodNumber(stored?.attention, baseline.attention) - baseline.attention) * decay,
    baseline,
    updatedAt: stored?.updatedAt,
  }
}

function moodWord(value) {
  if (value >= 0.7) return '充足'
  if (value >= 0.4) return '一般'
  return '偏低'
}

export function moodLine(config) {
  const mood = readMood(config)
  const line = `你现在的心情：${mood.mood}；精力${moodWord(mood.energy)}，注意力${moodWord(mood.attention)}。`
  return line.length > 200 ? line.slice(0, 197) + '…' : line
}

export function setMood(config, args = {}) {
  const previous = readMood(config)
  const mood = String(args.mood ?? '').trim().slice(0, 20)
  if (!mood) throw new Error('mood is required')
  const next = {
    mood,
    energy: moodNumber(args.energy, previous.energy),
    attention: moodNumber(args.attention, previous.attention),
    baseline: previous.baseline,
    updatedAt: new Date().toISOString(),
  }
  writeAtomic(moodPath(config), JSON.stringify(next, null, 2) + '\n')
  return next.mood
}

