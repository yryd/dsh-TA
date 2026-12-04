import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { writeAtomic } from '../storage/index.js'
import { clamp01, clampSigned } from './values.js'

const MOOD_BASELINE = { label: '平静', valence: 0, energy: 0.6, attention: 0.6 }
const MOOD_TAU_HOURS = { valence: 8, energy: 6, attention: 8 }
const MOOD_LABEL_TTL_HOURS = 12

function moodPath(config) {
  return resolve(config.taHome, 'state/mood.json')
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

/** 读取时按 tau 衰减到 baseline，不写文件。 */
export function readMood(config, nowMs = Date.now()) {
  const stored = readStoredMood(config)
  const baselineStored = stored.baseline && typeof stored.baseline === 'object' ? stored.baseline : {}
  const baseline = {
    label: typeof baselineStored.label === 'string' && baselineStored.label ? baselineStored.label : MOOD_BASELINE.label,
    valence: clampSigned(baselineStored.valence, MOOD_BASELINE.valence),
    energy: clamp01(baselineStored.energy, MOOD_BASELINE.energy),
    attention: clamp01(baselineStored.attention, MOOD_BASELINE.attention),
  }
  const current = stored.current && typeof stored.current === 'object' ? stored.current : {}
  const label = typeof current.label === 'string' && current.label ? current.label : baseline.label
  const rawValence = clampSigned(current.valence, baseline.valence)
  const rawEnergy = clamp01(current.energy, baseline.energy)
  const rawAttention = clamp01(current.attention, baseline.attention)
  const updatedAt = typeof current.updatedAt === 'string' ? current.updatedAt : null
  const updated = Date.parse(updatedAt ?? '')
  const hours = Number.isFinite(updated) ? Math.max(0, (nowMs - updated) / 3_600_000) : 24
  const decay = (value, base, tau) => base + (value - base) * Math.exp(-hours / tau)
  const valence = clampSigned(decay(rawValence, baseline.valence, MOOD_TAU_HOURS.valence))
  const energy = clamp01(decay(rawEnergy, baseline.energy, MOOD_TAU_HOURS.energy))
  const attention = clamp01(decay(rawAttention, baseline.attention, MOOD_TAU_HOURS.attention))
  return {
    label: hours <= MOOD_LABEL_TTL_HOURS ? label : labelFor(valence, energy),
    valence,
    energy,
    attention,
    baseline,
    updatedAt,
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
