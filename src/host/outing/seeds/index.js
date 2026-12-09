import {
  corpusFromStrings, fallbackCorpus, loadCorpus, sampleCorpusWords,
} from './corpus.js'
import { collectTrendCandidates } from './trend.js'
import { fetchCustomCandidates } from './custom.js'

/**
 * Outing random-seed generation.
 *
 *   generateSeedCandidates(config, {
 *     count = 3,
 *     exclude = [],          // recent keywords, avoided when possible
 *     signal,
 *     now = Date.now(),      // clock for the trend cache
 *     fetchImpl = globalThis.fetch,
 *     random = Math.random,
 *   }) -> {
 *     candidates: string[],  // exactly `count` unique strings
 *     seedSource: 'corpus' | 'trend' | 'custom' | 'mixed',
 *     fallback: string | null,
 *   }
 *
 * `config` is read defensively: missing fields fall back to the same defaults
 * as the host config schema, so old config objects and tests keep working.
 * Candidates are host-side only; callers must not expose them through the API.
 *
 * Source behaviour:
 *   - hybrid: count-1 corpus words from distinct categories + 1 trend word;
 *             trend failure -> all corpus, with `fallback` describing why.
 *   - corpus: offline corpus only.
 *   - trend:  trend words, topped up from the corpus when short.
 *   - custom: user provider, topped up from the corpus when short; on total
 *             failure it falls back to the corpus and never throws.
 *   - corpus load failure -> built-in tiny pool (extremely rare).
 */

const DEFAULT_COUNT = 3
const MAX_COUNT = 10
const MAX_CANDIDATE_CHARS = 80
const MODES = ['hybrid', 'corpus', 'trend', 'custom']

function normalizeCount(value) {
  const count = Number(value)
  if (!Number.isSafeInteger(count) || count < 1) return DEFAULT_COUNT
  return Math.min(MAX_COUNT, count)
}

function normalizeMode(value) {
  return MODES.includes(value) ? value : 'hybrid'
}

function normalizeExclude(value) {
  if (!Array.isArray(value)) return []
  const result = []
  for (const item of value) {
    const text = normalizeCandidate(item)
    if (text && !result.includes(text)) result.push(text)
  }
  return result
}

function normalizeCandidate(value) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.slice(0, MAX_CANDIDATE_CHARS)
}

function randomValue(random) {
  const value = Number(random())
  if (!Number.isFinite(value) || value <= 0) return 0
  return value >= 1 ? 0.999999999999 : value
}

function corpusState(options) {
  if (Array.isArray(options.corpusWords)) {
    const corpus = corpusFromStrings(options.corpusWords)
    if (corpus.count > 0) return { corpus, fallback: fallbackCorpus(), reason: null }
    return { corpus: fallbackCorpus(), fallback: null, reason: '语料为空，已用内置小池' }
  }
  try {
    return { corpus: loadCorpus(), fallback: fallbackCorpus(), reason: null }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      corpus: fallbackCorpus(),
      fallback: null,
      reason: `语料加载失败（${detail.slice(0, 80)}），已用内置小池`,
    }
  }
}

function pickFresh(values, { used, exclude, random }) {
  const fresh = []
  const seen = new Set()
  for (const value of values) {
    const candidate = normalizeCandidate(value)
    if (!candidate || used.includes(candidate) || seen.has(candidate)) continue
    seen.add(candidate)
    fresh.push(candidate)
  }
  let pool = fresh.filter(candidate => !exclude.includes(candidate))
  if (pool.length === 0) pool = fresh
  if (pool.length === 0) return null
  return pool[Math.floor(randomValue(random) * pool.length)]
}

function appendNote(notes, note) {
  if (!note) return
  if (!notes.includes(note)) notes.push(note)
}

/**
 * @param {object} [config]
 * @param {object} [options]
 * @param {number} [options.count]
 * @param {string[]} [options.exclude]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.now]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.random]
 * @param {string[]} [options.corpusWords] advanced/test override for the corpus
 * @returns {Promise<{candidates: string[], seedSource: string, fallback: string|null}>}
 */
export async function generateSeedCandidates(config = {}, options = {}) {
  const count = normalizeCount(options.count)
  const exclude = normalizeExclude(options.exclude)
  const signal = options.signal
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now()
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch
  const random = typeof options.random === 'function' ? options.random : Math.random
  const mode = normalizeMode(config?.outingRandomSource)
  const state = corpusState(options)
  const used = []
  const notes = []
  appendNote(notes, state.reason)

  const takeCorpus = (amount) => {
    const picked = []
    const sources = state.fallback ? [state.corpus, state.fallback] : [state.corpus]
    for (const corpus of sources) {
      if (picked.length >= amount) break
      const words = sampleCorpusWords(corpus, {
        count: amount - picked.length,
        exclude: [...exclude, ...used],
        random,
      })
      for (const word of words) {
        if (used.includes(word)) continue
        used.push(word)
        picked.push(word)
      }
    }
    return picked
  }

  const takeValues = (values, amount) => {
    const picked = []
    while (picked.length < amount) {
      const candidate = pickFresh(values, { used, exclude, random })
      if (!candidate) break
      used.push(candidate)
      picked.push(candidate)
    }
    return picked
  }

  if (mode === 'corpus') {
    const candidates = takeCorpus(count)
    return { candidates, seedSource: 'corpus', fallback: notes.length ? notes.join('；') : null }
  }

  if (mode === 'custom') {
    const result = await fetchCustomCandidates(config, { count, signal, fetchImpl, random })
    const custom = takeValues(result.candidates, count)
    if (custom.length === 0) {
      appendNote(notes, `自定义源不可用（${result.error ?? '无候选'}），已改用 ${count} 个语料候选`)
      return { candidates: takeCorpus(count), seedSource: 'corpus', fallback: notes.join('；') }
    }
    if (custom.length < count) {
      appendNote(notes, `自定义源候选不足，已补 ${count - custom.length} 个语料候选`)
      return {
        candidates: custom.concat(takeCorpus(count - custom.length)),
        seedSource: 'mixed',
        fallback: notes.length ? notes.join('；') : null,
      }
    }
    return { candidates: custom, seedSource: 'custom', fallback: notes.length ? notes.join('；') : null }
  }

  if (mode === 'trend') {
    const { items, errors } = await collectTrendCandidates({
      sources: config?.outingTrendSources, signal, now, fetchImpl,
    })
    if (errors.length) appendNote(notes, `当下层部分来源失败（${errors.join('；')}）`)
    const trend = takeValues(items.map(item => item.title), count)
    if (trend.length < count) {
      appendNote(notes, `当下层候选不足，已补 ${count - trend.length} 个语料候选`)
      return {
        candidates: trend.concat(takeCorpus(count - trend.length)),
        seedSource: trend.length === 0 ? 'corpus' : 'mixed',
        fallback: notes.join('；'),
      }
    }
    return { candidates: trend, seedSource: 'trend', fallback: notes.length ? notes.join('；') : null }
  }

  // hybrid
  const corpusTarget = Math.max(0, count - 1)
  const picked = takeCorpus(corpusTarget)
  let trendCount = 0
  if (picked.length < count) {
    const { items, errors } = await collectTrendCandidates({
      sources: config?.outingTrendSources, signal, now, fetchImpl,
    })
    const trend = takeValues(items.map(item => item.title), count - picked.length)
    trendCount = trend.length
    picked.push(...trend)
    if (trendCount === 0) {
      appendNote(notes, `当下层不可用（${errors.join('；') || '未启用或没有候选'}），已改用 ${count} 个语料候选`)
    } else if (errors.length) {
      appendNote(notes, `当下层部分来源失败（${errors.join('；')}）`)
    }
  }
  if (picked.length < count) picked.push(...takeCorpus(count - picked.length))
  const corpusCount = picked.length - trendCount
  const seedSource = trendCount > 0
    ? (corpusCount > 0 ? 'mixed' : 'trend')
    : 'corpus'
  return {
    candidates: picked.slice(0, count),
    seedSource,
    fallback: notes.length ? notes.join('；') : null,
  }
}
