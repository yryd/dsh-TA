/**
 * 设置路由的 HTTP 适配层：方法、JSON body、64 KiB 上限、错误映射。
 */
import { BODY_LIMIT_BYTES } from './defaults.js'
import { SettingsError, badRequest, internal, tooLarge, unsupportedMedia } from './errors.js'
import {
  ROOT, assertAllowed, dispatch, findRoute, normalizeMethod, parseHttpPath,
} from './routes.js'

function isJsonContentType(value) {
  if (typeof value !== 'string') return false
  const [mediaType] = value.split(';')
  return mediaType.trim().toLowerCase() === 'application/json'
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return undefined
  if (headers[name] !== undefined) return headers[name]
  const key = Object.keys(headers).find(item => item.toLowerCase() === name.toLowerCase())
  return key === undefined ? undefined : headers[key]
}

function assertJsonRequest(request) {
  if (!isJsonContentType(headerValue(request?.headers, 'content-type'))) throw unsupportedMedia()
}

/** 没有 body 的 POST（例如“随机”“现在出门”）允许省略 content-type。 */
function hasRequestBody(request) {
  const declared = Number(headerValue(request?.headers, 'content-length'))
  if (Number.isFinite(declared)) return declared > 0
  return String(headerValue(request?.headers, 'transfer-encoding') ?? '').toLowerCase().includes('chunked')
}

/** 用 for await 读取 body；超过 64 KiB 立即抛 413，由上层响应并结束请求。 */
async function readJsonBody(request, { allowEmpty = false } = {}) {
  const declared = Number(headerValue(request?.headers, 'content-length'))
  if (Number.isFinite(declared) && declared > BODY_LIMIT_BYTES) throw tooLarge()

  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > BODY_LIMIT_BYTES) throw tooLarge()
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) {
    if (allowEmpty) return {}
    throw badRequest('INVALID_JSON', '请求体不能为空')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw badRequest('INVALID_JSON', '请求体不是合法的 JSON')
  }
}

function responseGone(response) {
  return !response
    || response.destroyed === true
    || response.writableEnded === true
    || response.headersSent === true
}

function writeJson(response, status, payload, extraHeaders, onEnd) {
  if (responseGone(response)) return
  const body = JSON.stringify(payload)
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(extraHeaders ?? {}),
  }
  try {
    response.writeHead(status, headers)
    if (typeof onEnd === 'function') response.end(body, onEnd)
    else response.end(body)
  } catch {
    /* 客户端已经断开时不再抛错 */
  }
}

function logWarn(host, message, error) {
  try {
    const logger = host?.logger ?? host?.ctx?.logger
    logger?.warn?.(message, error)
  } catch {
    /* 日志失败不能影响响应 */
  }
}

function mapError(host, error) {
  if (error instanceof SettingsError) {
    const headers = error.allow
      ? { allow: Array.isArray(error.allow) ? error.allow.join(', ') : String(error.allow) }
      : undefined
    return {
      status: error.status,
      payload: { ok: false, error: { code: error.code, message: error.message } },
      headers,
      overflow: error.status === 413,
    }
  }
  logWarn(host, `[dsh-ta] 设置接口处理失败：${error instanceof Error ? error.message : String(error)}`, error)
  const fallback = internal()
  return {
    status: 500,
    payload: { ok: false, error: { code: fallback.code, message: fallback.message } },
    overflow: false,
  }
}

function writeError(host, request, response, error) {
  try {
    const mapped = mapError(host, error)
    const onEnd = mapped.overflow
      ? () => {
        try {
          if (!request?.destroyed) request?.destroy?.()
        } catch {
          /* 请求已经结束 */
        }
      }
      : undefined
    writeJson(response, mapped.status, mapped.payload, mapped.headers, onEnd)
  } catch {
    /* 响应阶段不再抛错 */
  }
}

async function handleRequest(host, request, response) {
  try {
    const method = normalizeMethod(request?.method)
    const path = parseHttpPath(request?.url)
    const { route } = findRoute(path)
    assertAllowed(route, method)
    let body
    if (method === 'POST' || method === 'PUT') {
      if (method === 'PUT' || hasRequestBody(request)) assertJsonRequest(request)
      body = await readJsonBody(request, { allowEmpty: method === 'POST' })
    }
    const result = await dispatch(host, { method, path, body })
    writeJson(response, result.status, result.payload)
  } catch (error) {
    writeError(host, request, response, error)
  }
}

export function mountSettingsRoutes(ctx, config, host) {
  if (typeof ctx?.inject !== 'function') return
  const settingsHost = host ?? { ctx, config, logger: ctx?.logger }
  try {
    ctx.inject(['webServer'], scope => {
      const server = scope?.webServer ?? scope?.get?.('webServer')
      if (typeof server?.register !== 'function') return
      if (typeof scope?.effect !== 'function') {
        logWarn(settingsHost, '[dsh-ta] webServer 作用域缺少 effect，设置路由没有注册')
        return
      }
      try {
        scope.effect(() => server.register({
          kind: 'prefix',
          path: ROOT,
          auth: 'required',
          handler: (request, response) => handleRequest(settingsHost, request, response),
        }), 'dsh-ta settings route')
      } catch (error) {
        logWarn(settingsHost, `[dsh-ta] 设置路由注册失败：${error instanceof Error ? error.message : String(error)}`, error)
      }
    })
  } catch (error) {
    logWarn(settingsHost, `[dsh-ta] 设置路由注入失败：${error instanceof Error ? error.message : String(error)}`, error)
  }
}
