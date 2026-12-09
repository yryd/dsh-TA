/**
 * Online "now" layer for outing random seeds.
 *
 * Sources are non-official public endpoints; every source is fetched with a
 * timeout, isolated from the others, and cached in memory for 30 minutes.
 * Failures never throw to the caller: they are reported as errors and the
 * caller falls back to the offline corpus.
 */

const CACHE_TTL_MS = 30 * 60 * 1000
const DEFAULT_TIMEOUT_MS = 8000
const MAX_TITLE_CHARS = 80

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
// 最低限度的低质/NSFW 过滤；命中就换下一个候选，不做内容改写。
const BLOCK_PATTERN = /(色情|成人视频|裸聊|性爱|约炮|赌博|博彩|毒品|自杀|血腥)/i

export const TREND_SOURCE_IDS = ['bilibili', 'moegirl', 'zhihu']
export const DEFAULT_TREND_SOURCES = ['bilibili', 'moegirl']

const BILIBILI_URL = 'https://api.bilibili.com/x/web-interface/popular?ps=20&pn=1'
const MOEGIRL_URL = 'https://mzh.moegirl.org.cn/api.php?action=query&list=random&rnnamespace=0&rnlimit=1&format=json'
const ZHIHU_URL = 'https://api.zhihu.com/topstory/hot-list?limit=10'

const cache = new Map()

export function clearTrendCache() {
  cache.clear()
}

export function normalizeTrendSources(value) {
  if (!Array.isArray(value)) return DEFAULT_TREND_SOURCES.slice()
  const result = []
  for (const item of value) {
    const id = String(item).trim()
    if (!TREND_SOURCE_IDS.includes(id) || result.includes(id)) continue
    result.push(id)
  }
  return result
}

function cleanTitle(value) {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  const clipped = text.slice(0, MAX_TITLE_CHARS)
  return BLOCK_PATTERN.test(clipped) ? '' : clipped
}

// Node builds without full ICU cannot decode GBK; utf-8 at least keeps the
// request from failing outright.
function decodeGbk(buffer) {
  try {
    return new TextDecoder('gbk').decode(buffer)
  } catch {
    return new TextDecoder('utf-8').decode(buffer)
  }
}

// api.zhihu.com carries no charset in content-type. It has been observed
// returning UTF-8 (2026-12) while earlier measurements saw GBK bytes, so use a
// strict UTF-8 decode first and fall back to GBK for genuinely non-UTF-8 bodies.
function decodeJsonBytes(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return decodeGbk(buffer)
  }
}

async function bilibiliCandidates(response) {
  if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`)
  const data = await response.json()
  if (data?.code !== 0) throw new Error(`bilibili code ${data?.code ?? 'unknown'}`)
  const list = data?.data?.list
  if (!Array.isArray(list)) throw new Error('bilibili response has no data.list')
  return list.map(item => cleanTitle(item?.title)).filter(Boolean)
}

async function moegirlCandidates(response) {
  if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`)
  const data = await response.json()
  const title = cleanTitle(data?.query?.random?.[0]?.title)
  return title ? [title] : []
}

async function zhihuCandidates(response) {
  if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`)
  // `content-type: application/json` has no charset, so decode explicitly
  // instead of relying on response.json().
  const buffer = await response.arrayBuffer()
  const data = JSON.parse(decodeJsonBytes(buffer))
  if (!Array.isArray(data?.data)) throw new Error('zhihu response has no data list')
  return data.data.map(item => cleanTitle(item?.target?.title)).filter(Boolean)
}

const FETCHERS = {
  bilibili: {
    url: BILIBILI_URL,
    headers: {
      'user-agent': BROWSER_UA,
      referer: 'https://www.bilibili.com/',
      accept: 'application/json',
    },
    parse: bilibiliCandidates,
  },
  moegirl: {
    url: MOEGIRL_URL,
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json',
    },
    parse: moegirlCandidates,
  },
  zhihu: {
    url: ZHIHU_URL,
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json',
    },
    parse: zhihuCandidates,
  },
}

async function requestWithTimeout(fetchImpl, url, init, { signal, timeoutMs }) {
  if (signal?.aborted) throw new Error('aborted')
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  timer.unref?.()
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal })
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

function cachedCandidates(id, now) {
  const entry = cache.get(id)
  if (!entry) return null
  const age = now - entry.at
  if (age >= 0 && age < CACHE_TTL_MS) return entry.candidates.slice()
  return null
}

async function fetchSource(id, { signal, now, fetchImpl, timeoutMs }) {
  const cached = cachedCandidates(id, now)
  if (cached) return cached
  const source = FETCHERS[id]
  const response = await requestWithTimeout(fetchImpl, source.url, {
    method: 'GET',
    headers: source.headers,
  }, { signal, timeoutMs })
  const candidates = await source.parse(response)
  if (candidates.length === 0) throw new Error('empty response')
  cache.set(id, { at: now, candidates })
  return candidates
}

/**
 * Fetch the enabled trend sources in parallel.
 *
 * @param {object} [options]
 * @param {string[]} [options.sources] source ids, defaults to bilibili + moegirl
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.now] clock used for the 30 minute cache
 * @param {typeof fetch} [options.fetchImpl]
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{ items: {source: string, title: string}[], errors: string[] }>}
 */
export async function collectTrendCandidates({
  sources,
  signal,
  now = Date.now(),
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const ids = normalizeTrendSources(sources)
  const errors = []
  const collected = new Map()
  await Promise.all(ids.map(async (id) => {
    try {
      const candidates = await fetchSource(id, { signal, now, fetchImpl, timeoutMs })
      collected.set(id, candidates)
    } catch (error) {
      if (signal?.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      errors.push(`${id}: ${message.slice(0, 200)}`)
    }
  }))
  const items = []
  for (const id of ids) {
    for (const title of collected.get(id) ?? []) items.push({ source: id, title })
  }
  return { items, errors }
}
