import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { localDateText, writeAtomic } from '../storage/index.js'
import { appendAppraisal } from './appraisals.js'
import { readMood, writeMood } from './mood.js'
import { clamp01, clampSigned } from './values.js'

export const FEEL_LIMITS_FILE = 'state/feel-limits.json'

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
