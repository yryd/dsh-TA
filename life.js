import { readFileSync, readdirSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { localDateText, todayText, withinHome, writeAtomic } from './storage.js'
import { readMaintenanceLock } from './maintenance/lock.js'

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

const MOOD_BASELINE = { label: '平静', valence: 0, energy: 0.6, attention: 0.6 }
const MOOD_TAU_HOURS = { valence: 8, energy: 6, attention: 8 }
const MOOD_LABEL_TTL_HOURS = 12
export const APPRAISAL_FILE = 'state/appraisals.jsonl'
export const APPRAISAL_LIMIT = 500
export const FEEL_LIMITS_FILE = 'state/feel-limits.json'

function moodPath(config) {
  return resolve(config.taHome, 'state/mood.json')
}

function clamp01(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback
}

function clampSigned(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.max(-1, Math.min(1, number)) : fallback
}

function labelFor(valence, energy) {
  if (valence <= -0.35) return energy < 0.4 ? '低落' : '烦躁'
  if (valence >= 0.45) return energy >= 0.6 ? '愉快' : '温暖'
  if (energy < 0.35) return '疲惫'
  if (energy >= 0.75) return '有精神'
  return '平静'
}

function readStoredMood(config) {
  try {
    const value = JSON.parse(readFileSync(moodPath(config), 'utf8'))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

/**
 * 读取时衰减到 baseline，不写文件。
 * 兼容旧格式：mood → label，energy/attention → 当前值，baseline.mood → baseline.label。
 */
export function readMood(config, nowMs = Date.now()) {
  const stored = readStoredMood(config)
  const baseline = {
    label: typeof stored?.baseline?.label === 'string'
      ? stored.baseline.label
      : (typeof stored?.baseline?.mood === 'string' ? stored.baseline.mood : MOOD_BASELINE.label),
    valence: clampSigned(stored?.baseline?.valence, MOOD_BASELINE.valence),
    energy: clamp01(stored?.baseline?.energy, MOOD_BASELINE.energy),
    attention: clamp01(stored?.baseline?.attention, MOOD_BASELINE.attention),
  }
  const current = stored?.current && typeof stored.current === 'object' ? stored.current : null
  const label = typeof current?.label === 'string'
    ? current.label
    : (typeof stored?.mood === 'string' && stored.mood ? stored.mood : baseline.label)
  const rawValence = clampSigned(current?.valence ?? stored?.valence, baseline.valence)
  const rawEnergy = clamp01(current?.energy ?? stored?.energy, baseline.energy)
  const rawAttention = clamp01(current?.attention ?? stored?.attention, baseline.attention)
  const updatedAt = typeof current?.updatedAt === 'string' ? current.updatedAt : stored?.updatedAt
  const updated = Date.parse(updatedAt ?? '')
  const hours = Number.isFinite(updated) ? Math.max(0, (nowMs - updated) / 3_600_000) : 24
  const decay = key => baseline[key] + (raw0(key) - baseline[key]) * Math.exp(-hours / MOOD_TAU_HOURS[key])
  const raw0 = key => (key === 'valence' ? rawValence : key === 'energy' ? rawEnergy : rawAttention)
  const valence = clampSigned(decay('valence'))
  const energy = clamp01(decay('energy'))
  const attention = clamp01(decay('attention'))
  return {
    label: hours <= MOOD_LABEL_TTL_HOURS ? label : labelFor(valence, energy),
    valence,
    energy,
    attention,
    baseline,
    updatedAt: updatedAt ?? null,
    hours,
    raw: { label, valence: rawValence, energy: rawEnergy, attention: rawAttention },
  }
}

/** 写当前情绪；baseline 不变。 */
export function writeMood(config, patch = {}, nowMs = Date.now()) {
  const previous = readMood(config, nowMs)
  const label = typeof patch.label === 'string' && patch.label.trim()
    ? patch.label.trim().slice(0, 20)
    : previous.raw.label
  const current = {
    label,
    valence: clampSigned(patch.valence, previous.raw.valence),
    energy: clamp01(patch.energy, previous.raw.energy),
    attention: clamp01(patch.attention, previous.raw.attention),
    updatedAt: new Date(nowMs).toISOString(),
  }
  const next = { baseline: previous.baseline, current }
  writeAtomic(moodPath(config), JSON.stringify(next, null, 2) + '\n')
  return readMood(config, nowMs)
}

/** 维护情绪阶段：把整合结果写回 current。 */
export function applyEmotionUpdate(config, update, nowMs = Date.now()) {
  return writeMood(config, {
    label: update.label,
    valence: update.valence,
    energy: update.energy,
    attention: update.attention,
  }, nowMs)
}

function moodWord(value) {
  if (value >= 0.7) return '充足'
  if (value >= 0.4) return '一般'
  return '偏低'
}

export function moodLine(config) {
  const mood = readMood(config)
  const line = `你现在的心情：${mood.label}；精力${moodWord(mood.energy)}，注意力${moodWord(mood.attention)}。`
  return line.length > 200 ? line.slice(0, 197) + '…' : line
}

/** 兼容旧调用：只给 label 也能写。 */
export function setMood(config, args = {}) {
  const label = String(args.label ?? args.mood ?? '').trim().slice(0, 20)
  if (!label) throw new Error('mood is required')
  const next = writeMood(config, {
    label,
    valence: args.valence,
    energy: args.energy,
    attention: args.attention,
  })
  return next.label
}

export function appraisalsPath(config) {
  return resolve(config.taHome, APPRAISAL_FILE)
}

export function readAppraisals(config) {
  let text = ''
  try {
    text = readFileSync(appraisalsPath(config), 'utf8')
  } catch {
    return []
  }
  const records = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (value && typeof value === 'object') records.push(value)
    } catch {
      /* 损坏行跳过 */
    }
  }
  return records
}

export function appendAppraisal(config, entry) {
  const record = {
    id: typeof entry?.id === 'string' && entry.id ? entry.id : `appraisal:${randomUUID()}`,
    at: typeof entry?.at === 'string' && entry.at ? entry.at : new Date().toISOString(),
    event: String(entry?.event ?? '').trim(),
    why: String(entry?.why ?? '').trim(),
    intensity: clamp01(entry?.intensity, 0),
    valence: clampSigned(entry?.valence, 0),
    energy: clamp01(entry?.energy, 0.6),
    attention: clamp01(entry?.attention, 0.6),
    label: typeof entry?.label === 'string' ? entry.label.slice(0, 20) : '',
    sources: Array.isArray(entry?.sources) ? entry.sources.map(String).slice(0, 10) : [],
    provenance: entry?.provenance === 'explicit' ? 'explicit' : 'inferred',
  }
  const kept = [...readAppraisals(config), record].slice(-APPRAISAL_LIMIT)
  writeAtomic(appraisalsPath(config), kept.map(item => JSON.stringify(item)).join('\n') + '\n')
  return record
}

function feelLimitsPath(config) {
  return resolve(config.taHome, FEEL_LIMITS_FILE)
}

function readFeelLimits(config, date) {
  try {
    const value = JSON.parse(readFileSync(feelLimitsPath(config), 'utf8'))
    if (value?.day === date) {
      return {
        day: date,
        globalCount: Number.isSafeInteger(value.globalCount) ? value.globalCount : 0,
        sessions: value.sessions && typeof value.sessions === 'object' ? value.sessions : {},
        turns: value.turns && typeof value.turns === 'object' ? value.turns : {},
      }
    }
  } catch {
    /* fall through */
  }
  return { day: date, globalCount: 0, sessions: {}, turns: {} }
}

/**
 * ta_feel：写 appraisal + 当前情绪，并执行限频。
 * 限频：每轮 1 次、每会话 3 次/日、全局 6 次/日。
 */
export function recordFeel(config, {
  event, why, valence, energy, attention, label, sources = [], sessionId, turn, nowMs = Date.now(),
} = {}) {
  const eventText = String(event ?? '').trim()
  const whyText = String(why ?? '').trim()
  if (!eventText || !whyText) throw new Error('event and why are required')
  const date = localDateText(config, nowMs)
  const limits = readFeelLimits(config, date)
  const sessionKey = String(sessionId ?? 'unknown')
  const turnKey = `${sessionKey}:${turn ?? 'unknown'}`
  if (limits.turns[turnKey]) throw new Error('这一轮已经记录过情绪了')
  const sessionCount = Number(limits.sessions[sessionKey]) || 0
  if (sessionCount >= 3) throw new Error('这个会话今天记录情绪的次数已用完')
  if (limits.globalCount >= 6) throw new Error('今天记录情绪的次数已用完')

  const previous = readMood(config, nowMs)
  const nextValence = clampSigned(valence, previous.valence)
  const nextEnergy = clamp01(energy, previous.energy)
  const nextAttention = clamp01(attention, previous.attention)
  const intensity = Math.max(
    Math.abs(nextValence - previous.valence),
    Math.abs(nextEnergy - previous.energy),
    Math.abs(nextAttention - previous.attention),
  )
  const nextLabel = typeof label === 'string' && label.trim() ? label.trim().slice(0, 20) : previous.label
  const appraisal = appendAppraisal(config, {
    at: new Date(nowMs).toISOString(),
    event: eventText,
    why: whyText,
    intensity: clamp01(intensity, 0),
    valence: nextValence,
    energy: nextEnergy,
    attention: nextAttention,
    label: nextLabel,
    sources,
    provenance: 'explicit',
  })
  writeMood(config, { label: nextLabel, valence: nextValence, energy: nextEnergy, attention: nextAttention }, nowMs)
  limits.globalCount += 1
  limits.sessions[sessionKey] = sessionCount + 1
  limits.turns[turnKey] = true
  writeAtomic(feelLimitsPath(config), JSON.stringify(limits) + '\n')
  return { appraisal, intensity }
}

/** 某天（默认今天）的 appraisal 条数；情绪整合只在该天有条目时运行。 */
export function appraisalCountForDay(config, dateText = localDateText(config)) {
  return readAppraisals(config).filter(item => localDateText(config, Date.parse(item.at ?? '')) === dateText).length
}
