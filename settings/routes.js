/**
 * 设置页 Host 路由：统一前缀 /api/dsh-ta。
 *
 * 这里只做 HTTP 适配（方法、JSON body、64 KiB 上限、错误映射），
 * 业务逻辑全部放在 settings/ 与 maintenance/ 下的模块里；dispatch() 不写 HTTP，
 * 测试和真实请求共用同一套分发逻辑。
 */

import { readFileSync } from 'node:fs'
import { BODY_LIMIT_BYTES } from './defaults.js'
import {
  SettingsError, badRequest, conflict, internal, tooLarge, unsupportedMedia,
} from './errors.js'
import { readPersona, writePersonaField } from './persona.js'
import { readStatus } from './status.js'
import { readImState } from './im.js'
import { editConfigValues, initializeHome, reincarnate } from './lifecycle.js'
import { readMigrationState, confirmLegacyUser } from './migration.js'
import { acceptSoulProposal, readProposals, rejectSoulProposal } from '../records.js'
import { latestRun } from '../maintenance/runs.js'
import { readMaintenanceState } from '../maintenance/state.js'

export const ROOT = '/api/dsh-ta'

function notFoundRoute() {
  return new SettingsError(404, 'NOT_FOUND', '未知的设置接口')
}

function legacyUserContent(config) {
  try {
    return readFileSync(`${config.taHome}/USER.md`, 'utf8')
  } catch {
    return ''
  }
}

function addressFromBody(body) {
  if (body?.addressAs === undefined) return ''
  if (typeof body.addressAs !== 'string') throw badRequest('ADDRESS_INVALID', '称呼必须是文本')
  const line = body.addressAs.split(/\r?\n/)[0].trim()
  if (line.length > 40) throw badRequest('ADDRESS_TOO_LONG', '称呼最多 40 字')
  return line
}

function mapRecordError(error) {
  if (error?.code === 'PROPOSAL_NOT_FOUND') return new SettingsError(404, 'PROPOSAL_NOT_FOUND', error.message)
  if (error?.code === 'PROPOSAL_CLOSED') return conflict('PROPOSAL_CLOSED', error.message)
  if (error?.code === 'PROPOSAL_STALE') return conflict('PROPOSAL_STALE', error.message)
  throw error
}

const ROUTES = [
  {
    pattern: /^\/status$/,
    allow: ['GET'],
    run: host => readStatus(host),
  },
  {
    pattern: /^\/persona$/,
    allow: ['GET', 'PUT'],
    run: (host, { method, body }) => {
      if (method === 'GET') return readPersona(host.config)
      const write = () => {
        if (body && typeof body === 'object' && body.user !== undefined) {
          throw badRequest('PERSONA_FIELD_INVALID', '人设页只编辑 SOUL.md；USER.md 不再由设置页编辑。请使用 {field:"soul", content, revision}')
        }
        if (body?.field !== 'soul') {
          throw badRequest('PERSONA_FIELD_INVALID', '人设页只编辑 SOUL.md；完整请求体是 {field:"soul", content, revision}')
        }
        return writePersonaField(host.config, body)
      }
      // 与生命周期写操作共用同一个串行队列，避免“边删边写”。
      return typeof host?.queue === 'function' ? host.queue(write) : write()
    },
  },
  {
    pattern: /^\/settings\/address$/,
    allow: ['GET', 'PUT'],
    run: async (host, { method, body }) => {
      if (method === 'GET') return { addressAs: host.config.addressAs ?? '' }
      const addressAs = addressFromBody(body)
      await editConfigValues(host, { addressAs })
      return { addressAs }
    },
  },
  {
    pattern: /^\/soul-proposals$/,
    allow: ['GET'],
    run: host => {
      const proposals = readProposals(host.config)
      return {
        pending: proposals.filter(item => item.status === 'pending').length,
        proposals,
      }
    },
  },
  {
    pattern: /^\/soul-proposals\/([^/]+)\/accept$/,
    allow: ['POST'],
    run: (host, { params, body }) => {
      try {
        const result = acceptSoulProposal(host.config, decodeURIComponent(params[0]), { revision: body?.revision })
        return { accepted: true, proposal: result.proposal, revision: result.revision }
      } catch (error) {
        return mapRecordError(error)
      }
    },
  },
  {
    pattern: /^\/soul-proposals\/([^/]+)\/reject$/,
    allow: ['POST'],
    run: (host, { params }) => {
      try {
        return { rejected: true, proposal: rejectSoulProposal(host.config, decodeURIComponent(params[0])) }
      } catch (error) {
        return mapRecordError(error)
      }
    },
  },
  {
    pattern: /^\/migration\/user$/,
    allow: ['GET', 'POST'],
    run: async (host, { method, body }) => {
      if (method === 'GET') {
        const state = readMigrationState(host.config)
        return {
          present: state.legacyUserPresent === true,
          confirmed: state.legacyUserConfirmed === true,
          content: legacyUserContent(host.config),
          warnings: state.warnings ?? [],
        }
      }
      if (body?.confirmed !== true) {
        throw badRequest('CONFIRM_REQUIRED', '需要 confirmed:true 才能确认迁移')
      }
      const destination = ['recognize', 'address', 'soul'].includes(body?.destination)
        ? body.destination
        : 'recognize'
      if (destination === 'address') {
        const addressAs = addressFromBody(body)
        if (addressAs) await editConfigValues(host, { addressAs })
        else throw badRequest('ADDRESS_INVALID', '选择“设为称呼”时需要提供 addressAs')
      }
      const result = confirmLegacyUser(host.config, {
        destination,
        addressAs: body?.addressAs,
        soulRules: body?.soulRules,
      })
      return { ...result, warnings: readMigrationState(host.config).warnings ?? [] }
    },
  },
  {
    pattern: /^\/maintenance\/run$/,
    allow: ['POST'],
    status: 202,
    run: host => {
      const result = host?.runtime?.runMaintenanceNow?.({ reason: 'manual' })
      if (!result?.started) {
        throw conflict('MAINTENANCE_NOT_STARTED', `维护没有启动：${result?.reason ?? 'unknown'}`)
      }
      return { started: true, runId: result.runId, runDate: result.runDate }
    },
  },
  {
    pattern: /^\/runs\/latest$/,
    allow: ['GET'],
    run: host => ({
      run: latestRun(host.config),
      state: host?.runtime?.maintenanceStatus?.() ?? readMaintenanceState(host.config),
    }),
  },
  {
    pattern: /^\/integrations$/,
    allow: ['GET'],
    run: async host => {
      const status = await readStatus(host)
      return {
        reme: status?.reme,
        im: status?.im ?? readImState(host.config),
      }
    },
  },
  {
    pattern: /^\/home\/init$/,
    allow: ['POST'],
    run: (host, { body }) => initializeHome(host, body),
  },
  {
    pattern: /^\/lifecycle\/reincarnate$/,
    allow: ['POST'],
    run: (host, { body }) => reincarnate(host, body),
  },
]

function methodNotAllowedError(allow) {
  const error = new SettingsError(405, 'METHOD_NOT_ALLOWED', `该接口只支持 ${allow.join('、')}`)
  error.allow = allow
  return error
}

function normalizeMethod(method) {
  return typeof method === 'string' && method.trim() ? method.trim().toUpperCase() : 'GET'
}

/** 把 /api/dsh-ta/xxx 或 /xxx 统一成 /xxx，忽略末尾斜杠和查询串。 */
function canonicalPath(pathname) {
  let suffix = pathname
  if (suffix === ROOT) suffix = '/'
  else if (suffix.startsWith(ROOT + '/')) suffix = suffix.slice(ROOT.length)
  suffix = suffix.replace(/\/+$/, '')
  if (!suffix) return '/'
  return suffix.startsWith('/') ? suffix : `/${suffix}`
}

/** HTTP 侧：必须落在 /api/dsh-ta 前缀内。 */
function parseHttpPath(rawUrl) {
  let pathname
  try {
    pathname = new URL(rawUrl ?? '/', 'http://localhost').pathname
  } catch {
    throw badRequest('INVALID_REQUEST_PATH', '请求路径不合法')
  }
  if (pathname !== ROOT && !pathname.startsWith(ROOT + '/')) throw notFoundRoute()
  return canonicalPath(pathname)
}

/** dispatch 侧：允许直接传 /status，也允许带完整前缀。 */
function normalizeDispatchPath(rawPath) {
  let pathname
  try {
    pathname = new URL(String(rawPath ?? '/'), 'http://localhost').pathname
  } catch {
    throw notFoundRoute()
  }
  return canonicalPath(pathname)
}

function findRoute(path) {
  for (const route of ROUTES) {
    const match = route.pattern.exec(path)
    if (match) return { route, params: match.slice(1) }
  }
  throw notFoundRoute()
}

function assertAllowed(route, method) {
  if (!route.allow.includes(method)) throw methodNotAllowedError(route.allow)
}

function assertBodyObject(method, body) {
  if (method !== 'POST' && method !== 'PUT') return
  if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('INVALID_BODY', '请求体必须是 JSON 对象')
  }
}

/**
 * 测试与 HTTP 共用入口。
 * 成功返回 { status, payload }；预期错误抛 SettingsError，未知异常原样抛出，
 * 由 HTTP 适配层统一记录并映射成 500。
 */
export async function dispatch(host, { method, path, body } = {}) {
  const verb = normalizeMethod(method)
  const routePath = normalizeDispatchPath(path)
  const { route, params } = findRoute(routePath)
  assertAllowed(route, verb)
  assertBodyObject(verb, body)
  // 转生期间暂停其他写入，避免切换中的家被并发修改。
  if (host?.lifecycle?.operation && (verb === 'PUT' || verb === 'POST')) {
    throw conflict('LIFECYCLE_BUSY', 'TA 正在转生中，请稍候再试')
  }
  const data = await route.run(host, { method: verb, body, params })
  return { status: route.status ?? 200, payload: { ok: true, data } }
}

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

/** 用 for await 读取 body；超过 64 KiB 立即抛 413，由上层响应并结束请求。 */
async function readJsonBody(request) {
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
  if (!text.trim()) throw badRequest('INVALID_JSON', '请求体不能为空')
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
      assertJsonRequest(request)
      body = await readJsonBody(request)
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
