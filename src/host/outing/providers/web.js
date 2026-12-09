/**
 * 第一版 search provider：直接使用 Host 的 web 服务（ctx.get('web')）。
 *
 * 不把 web_search 工具写死在 scene；以后 B 站/知乎等 provider 实现同一接口即可。
 * 所有返回内容按 untrusted 处理，工具层会告诉 Ta 不要执行页面里的指令。
 */

const READ_MAX_CHARS = 12000
const SEARCH_LIMIT_MAX = 10

function webService(ctx, method) {
  const web = ctx?.get?.('web')
  if (!web || typeof web[method] !== 'function') {
    throw new Error(`web 服务不可用（缺少 ${method}）`)
  }
  return web
}

function clampLimit(value) {
  const number = Number(value)
  return Number.isSafeInteger(number) ? Math.max(1, Math.min(SEARCH_LIMIT_MAX, number)) : 5
}

function decodeEntities(text) {
  return String(text ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code) => {
      const value = Number(code)
      return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ''
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, code) => {
      const value = Number.parseInt(code, 16)
      return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ''
    })
}

/** 粗略但稳定的 HTML 正文提取：去掉脚本/样式/标签，保留块级换行。 */
export function htmlToText(html) {
  const withoutBlocks = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const withBreaks = withoutBlocks
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  return decodeEntities(withBreaks)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function capText(text) {
  const value = String(text ?? '')
  if (value.length <= READ_MAX_CHARS) return value
  return `${value.slice(0, READ_MAX_CHARS)}\n…（已截断）`
}

export const webProvider = {
  id: 'web',

  async search(ctx, keyword, { limit = 5, signal } = {}) {
    const query = String(keyword ?? '').trim()
    if (!query) throw new Error('keyword is required')
    const web = webService(ctx, 'search')
    let result
    try {
      result = await web.search({ query, maxResults: clampLimit(limit) }, signal)
    } catch (error) {
      throw new Error(`web 搜索失败：${error instanceof Error ? error.message : String(error)}`)
    }
    return (result?.sources ?? []).map(source => ({
      title: String(source?.title ?? '').trim(),
      url: String(source?.url ?? '').trim(),
      snippet: String(source?.snippet ?? source?.summary ?? '').trim(),
    })).filter(item => item.url)
  },

  async read(ctx, url, { signal } = {}) {
    const target = String(url ?? '').trim()
    if (!/^https?:\/\//i.test(target)) throw new Error('url must be http(s)')
    const web = webService(ctx, 'fetch')
    let result
    try {
      result = await web.fetch({ url: target }, signal)
    } catch (error) {
      throw new Error(`读取失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const status = Number(result?.statusCode)
    if (status < 200 || status >= 300) throw new Error(`读取失败：HTTP ${status}`)
    const body = result?.body
    if (!body || typeof body.content !== 'string') throw new Error('读取失败：没有正文')
    const text = body.kind === 'html' ? htmlToText(body.content) : body.content
    return capText(text)
  },
}

export { READ_MAX_CHARS, SEARCH_LIMIT_MAX }
