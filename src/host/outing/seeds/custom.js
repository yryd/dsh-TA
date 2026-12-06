/**
 * User supplied custom provider for outing random seeds.
 *
 * Settings:
 *   outingCustomUrl        URL template; `{count}` is replaced with the wanted
 *                          candidate count, `{random}` with a random number
 *   outingCustomJsonPath   dot separated path to the field that holds the
 *                          candidates, arrays anywhere in the path are flattened
 *                          e.g. `data.items.title`
 *   outingCustomHeader     one `Name: value` header (newline separated values are
 *                          also accepted), e.g. `Authorization: Bearer xxx`
 *   outingCustomTimeoutMs  request timeout, 1000-60000 ms
 *
 * Provider failures never throw to the caller; an empty candidate list and an
 * error string are returned instead.
 */

const DEFAULT_TIMEOUT_MS = 8000
const MAX_CANDIDATE_CHARS = 80

function randomValue(random) {
  const value = Number(random())
  if (!Number.isFinite(value) || value <= 0) return 0
  return value >= 1 ? 0.999999999999 : value
}

export function expandCustomUrl(template, { count, random = Math.random } = {}) {
  const text = typeof template === 'string' ? template.trim() : ''
  if (!text) return ''
  return text
    .replaceAll('{count}', String(count ?? 3))
    .replaceAll('{random}', String(Math.floor(randomValue(random) * 1e9)))
}

export function parseCustomHeaders(value) {
  const headers = {}
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) return headers
  for (const line of text.split(/\r\n|\r|\n/)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const name = line.slice(0, index).trim()
    const headerValue = line.slice(index + 1).trim()
    if (name && headerValue) headers[name] = headerValue
  }
  return headers
}

function flatten(value, output) {
  if (Array.isArray(value)) {
    for (const item of value) flatten(item, output)
    return
  }
  if (typeof value === 'string' || typeof value === 'number') {
    output.push(value)
  }
}

/**
 * Resolve a dot path against parsed JSON. Arrays at any level are traversed
 * element-wise, so `data.items.title` collects `title` from every item.
 */
export function readJsonPath(root, path) {
  const output = []
  const segments = typeof path === 'string'
    ? path.split('.').map(segment => segment.trim()).filter(Boolean)
    : []
  const walk = (node, index) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, index)
      return
    }
    if (index >= segments.length) {
      flatten(node, output)
      return
    }
    if (node && typeof node === 'object') walk(node[segments[index]], index + 1)
  }
  walk(root, 0)
  return output
}

function cleanCandidate(value) {
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text.slice(0, MAX_CANDIDATE_CHARS)
}

/**
 * @param {object} config host config subset (outingCustom* fields)
 * @param {object} [options]
 * @returns {Promise<{candidates: string[], error: string|null}>}
 */
export async function fetchCustomCandidates(config = {}, {
  count = 3,
  signal,
  fetchImpl = globalThis.fetch,
  random = Math.random,
} = {}) {
  const url = expandCustomUrl(config?.outingCustomUrl, { count, random })
  if (!url) return { candidates: [], error: '未配置自定义地址' }
  const timeoutMs = Number.isFinite(config?.outingCustomTimeoutMs)
    ? Math.max(1000, Math.min(60000, Math.round(config.outingCustomTimeoutMs)))
    : DEFAULT_TIMEOUT_MS
  if (signal?.aborted) return { candidates: [], error: 'aborted' }

  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs)
  timer.unref?.()
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        ...parseCustomHeaders(config?.outingCustomHeader),
      },
      signal: controller.signal,
    })
    if (response?.ok === false) throw new Error(`HTTP ${response?.status ?? 'error'}`)
    const data = typeof response?.json === 'function'
      ? await response.json()
      : JSON.parse(await response.text())
    const values = readJsonPath(data, config?.outingCustomJsonPath)
    const candidates = []
    const seen = new Set()
    for (const value of values) {
      const candidate = cleanCandidate(value)
      if (!candidate || seen.has(candidate)) continue
      seen.add(candidate)
      candidates.push(candidate)
    }
    if (candidates.length === 0) throw new Error('响应中没有找到候选')
    return { candidates, error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { candidates: [], error: message.slice(0, 200) }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}
