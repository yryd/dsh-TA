/**
 * 设置页 Host 路由：统一前缀 /api/dsh-ta。
 *
 * 这里只做 HTTP 适配（方法、JSON body、64 KiB 上限、错误映射），
 * 业务逻辑全部放在 settings/ 与 maintenance/ 下的模块里；dispatch() 不写 HTTP，
 * 测试和真实请求共用同一套分发逻辑。
 */

import { SettingsError, badRequest, conflict } from './errors.js'
import { readPersona, writePersonaField } from './persona.js'
import { readStatus } from './status.js'
import { readImState } from './im.js'
import { editConfigValues, initializeHome, reincarnate } from './lifecycle.js'
import { clearSoulProposals, readProposals } from '../records.js'
import { latestRun } from '../maintenance/runs.js'
import { normalizeTargets } from '../maintenance/engine.js'
import { readMaintenanceState } from '../maintenance/state.js'
import {
  listReviewPrompts,
  readReviewPrompt,
  readReviewPromptHistory,
  resetReviewPrompt,
  writeReviewPrompt,
} from '../maintenance/review-prompts.js'

export const ROOT = '/api/dsh-ta'

function notFoundRoute() {
  return new SettingsError(404, 'NOT_FOUND', '未知的设置接口')
}

function addressFromBody(body) {
  if (body?.addressAs === undefined) return ''
  if (typeof body.addressAs !== 'string') throw badRequest('ADDRESS_INVALID', '称呼必须是文本')
  const line = body.addressAs.split(/\r?\n/)[0].trim()
  if (line.length > 40) throw badRequest('ADDRESS_TOO_LONG', '称呼最多 40 字')
  return line
}

function promptId(value) {
  try {
    return decodeURIComponent(String(value ?? ''))
  } catch {
    throw badRequest('PROMPT_INVALID', '提示词条目 id 不合法')
  }
}

function promptWrite(host, task) {
  return typeof host?.queue === 'function' ? host.queue(task) : task()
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
    pattern: /^\/soul-proposals\/clear$/,
    allow: ['POST'],
    run: host => clearSoulProposals(host.config),
  },
  {
    pattern: /^\/maintenance\/run$/,
    allow: ['POST'],
    status: 202,
    run: (host, { body }) => {
      let targets = null
      if (body?.targets !== undefined) {
        try {
          targets = normalizeTargets(body.targets)
        } catch {
          throw badRequest('TARGETS_INVALID', 'targets 必须是 emotion / diary / recent / self / user 的非空子集')
        }
      }
      const result = host?.runtime?.runMaintenanceNow?.({
        reason: 'manual',
        forceProfile: body?.forceProfile === true,
        targets,
      })
      if (!result?.started) {
        throw conflict('MAINTENANCE_NOT_STARTED', `回顾没有启动：${result?.reason ?? 'unknown'}`)
      }
      return { started: true, runId: result.runId, runDate: result.runDate, targets: result.targets ?? null }
    },
  },
  {
    pattern: /^\/runs\/latest$/,
    allow: ['GET'],
    run: host => {
      if (typeof host?.config?.taHome !== 'string' || host.config.taHome.length === 0) {
        return { run: null, state: null }
      }
      return {
        run: latestRun(host.config),
        state: host?.runtime?.maintenanceStatus?.() ?? readMaintenanceState(host.config),
      }
    },
  },
  {
    pattern: /^\/prompts\/review$/,
    allow: ['GET'],
    run: host => listReviewPrompts(host.config),
  },
  {
    pattern: /^\/prompts\/review\/([^/]+)\/history$/,
    allow: ['GET'],
    run: (host, { params }) => readReviewPromptHistory(host.config, promptId(params[0])),
  },
  {
    pattern: /^\/prompts\/review\/([^/]+)$/,
    allow: ['GET', 'PUT', 'DELETE'],
    run: (host, { method, body, params }) => {
      const id = promptId(params[0])
      if (method === 'GET') return readReviewPrompt(host.config, id)
      if (method === 'PUT') return promptWrite(host, () => writeReviewPrompt(host.config, id, body))
      return promptWrite(host, () => resetReviewPrompt(host.config, id))
    },
  },
  {
    pattern: /^\/integrations$/,
    allow: ['GET'],
    run: async host => {
      const status = await readStatus(host)
      return {
        reme: status?.reme,
        im: status?.im ?? readImState(host.config, host.ctx),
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

export function normalizeMethod(method) {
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
export function parseHttpPath(rawUrl) {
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

export function findRoute(path) {
  for (const route of ROUTES) {
    const match = route.pattern.exec(path)
    if (match) return { route, params: match.slice(1) }
  }
  throw notFoundRoute()
}

export function assertAllowed(route, method) {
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
  if (host?.lifecycle?.operation && (verb === 'PUT' || verb === 'POST' || verb === 'DELETE')) {
    throw conflict('LIFECYCLE_BUSY', 'TA 正在转生中，请稍候再试')
  }
  const data = await route.run(host, { method: verb, body, params })
  return { status: route.status ?? 200, payload: { ok: true, data } }
}
