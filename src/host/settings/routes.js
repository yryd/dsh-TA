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
import {
  clearHiddenSeeds, ensurePlan, readHistory, readOutingView, setHiddenSeeds, setTodayKeyword,
} from '../outing/index.js'
import { generateSeedCandidates } from '../outing/seeds/index.js'
import { runOutingNow } from '../outing/runner.js'
import {
  listOutingPrompts,
  readOutingPrompt,
  readOutingPromptHistory,
  resetOutingPrompt,
  writeOutingPrompt,
} from '../outing/prompts.js'
import { readTaskDetail, readTaskList } from '../tasks/view.js'
import { resetTaskProfile, writeTaskProfile } from '../tasks/profiles.js'
import { readTaskPreview } from '../tasks/preview.js'
import {
  readTaskComposition, resetTaskComposition, writeTaskComposition,
} from '../tasks/composition.js'
import { isTaHome } from './home.js'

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

function assertOutingHome(host) {
  const home = host?.config?.taHome
  if (typeof home !== 'string' || !home || !isTaHome(home)) {
    throw badRequest('OUTING_HOME_UNINITIALIZED', 'TA 的家尚未初始化')
  }
}

function outingKeyword(body) {
  if (body?.keyword === undefined || body?.keyword === null) return ''
  if (typeof body.keyword !== 'string') throw badRequest('OUTING_KEYWORD_INVALID', '今日关键词必须是文本')
  const text = body.keyword.trim()
  if (text.length > 200) throw badRequest('OUTING_KEYWORD_TOO_LONG', '今日关键词最多 200 字')
  return text
}

function outingDirection(body) {
  const direction = {}
  if (body?.keyword !== undefined) direction.keyword = outingKeyword(body)
  if (body?.mode !== undefined) {
    if (!['deepen', 'explore'].includes(body.mode)) throw badRequest('OUTING_MODE_INVALID', 'mode 必须是 deepen 或 explore')
    direction.mode = body.mode
  }
  if (body?.source !== undefined) {
    if (!['given', 'random', 'jurisdiction', 'memory'].includes(body.source)) {
      throw badRequest('OUTING_SOURCE_INVALID', 'source 不合法')
    }
    direction.source = body.source
  }
  return direction
}

function mapOutingError(error) {
  const code = error?.code
  if (code === 'OUTING_HOME_UNINITIALIZED') return badRequest(code, error.message)
  if (['OUTING_ACTIVE', 'OUTING_LIMIT', 'OUTING_BUSY', 'OUTING_BUDGET_EXHAUSTED'].includes(code)) {
    return conflict(code, error.message)
  }
  if (['OUTING_SEEDS_UNAVAILABLE', 'OUTING_SESSION_UNAVAILABLE'].includes(code)) {
    return new SettingsError(500, code, error.message)
  }
  return error
}

async function randomSeeds(host) {
  assertOutingHome(host)
  const config = host.config
  const base = ensurePlan(config)
  const ifVersion = Number.isSafeInteger(base.inputVersion) ? base.inputVersion : 0
  const generated = await generateSeedCandidates(config, {
    count: 3,
    exclude: readHistory(config).map(item => item.keyword).filter(Boolean),
  })
  const candidates = Array.isArray(generated?.candidates) ? generated.candidates : []
  if (candidates.length === 0) {
    throw new SettingsError(500, 'OUTING_SEEDS_UNAVAILABLE', '随机候选生成失败')
  }
  const saved = setHiddenSeeds(config, {
    candidates,
    seedSource: generated.seedSource ?? 'mixed',
    ifVersion,
  })
  const applied = Number(saved.inputVersion) === ifVersion + 1
  return {
    hasHiddenSeeds: saved.hiddenSeeds.length > 0,
    count: saved.hiddenSeeds.length,
    seedSource: saved.seedSource,
    fallback: generated.fallback ?? null,
    at: saved.at,
    stale: !applied,
  }
}


const ROUTES = [
  {
    pattern: /^\/status$/,
    allow: ['GET'],
    run: host => readStatus(host),
  },
  {
    pattern: /^\/outing$/,
    allow: ['GET'],
    run: host => readOutingView(host.config),
  },
  {
    pattern: /^\/outing\/(today|next)$/,
    allow: ['PUT'],
    run: (host, { body }) => {
      assertOutingHome(host)
      const keyword = outingKeyword(body)
      const plan = setTodayKeyword(host.config, keyword)
      return {
        keyword: plan.keyword,
        hasHiddenSeeds: plan.hiddenSeeds.length > 0,
      }
    },
  },
  {
    pattern: /^\/outing\/random$/,
    allow: ['POST', 'DELETE'],
    run: (host, { method }) => {
      if (method === 'POST') return randomSeeds(host)
      assertOutingHome(host)
      const plan = clearHiddenSeeds(host.config)
      return { hasHiddenSeeds: false, count: 0, keyword: plan.keyword }
    },
  },
  {
    pattern: /^\/outing\/run$/,
    allow: ['POST'],
    status: 202,
    run: async (host, { body }) => {
      assertOutingHome(host)
      try {
        const result = await runOutingNow(host.ctx, host.config, outingDirection(body))
        return { started: true, sessionId: result.sessionId }
      } catch (error) {
        throw mapOutingError(error)
      }
    },
  },
  {
    pattern: /^\/outing\/history$/,
    allow: ['GET'],
    run: host => ({
      items: typeof host?.config?.taHome === 'string' && host.config.taHome
        ? readHistory(host.config)
        : [],
    }),
  },
  {
    pattern: /^\/tasks$/,
    allow: ['GET'],
    run: host => readTaskList(host.config),
  },
  {
    pattern: /^\/tasks\/profiles\/([^/]+)$/,
    allow: ['PUT'],
    run: (host, { body, params }) => {
      const key = promptId(params[0])
      return promptWrite(host, () => writeTaskProfile(host.config, key, body?.profile, {
        revision: body?.revision,
      }))
    },
  },
  {
    pattern: /^\/tasks\/profiles\/([^/]+)\/reset$/,
    allow: ['POST'],
    run: (host, { body, params }) => {
      const key = promptId(params[0])
      return promptWrite(host, () => resetTaskProfile(host.config, key, { revision: body?.revision }))
    },
  },
  {
    pattern: /^\/tasks\/([^/]+)\/prompt-layout$/,
    allow: ['GET', 'PUT'],
    run: (host, { method, body, params }) => {
      const id = promptId(params[0])
      if (method === 'GET') {
        const composition = readTaskComposition(host.config, id)
        if (!composition) throw new SettingsError(404, 'TASK_NOT_FOUND', '没有这个任务')
        return composition
      }
      return promptWrite(host, () => writeTaskComposition(host.config, id, body, {
        revision: body?.revision,
      }))
    },
  },
  {
    pattern: /^\/tasks\/([^/]+)\/prompt-layout\/reset$/,
    allow: ['POST'],
    run: (host, { body, params }) => {
      const id = promptId(params[0])
      return promptWrite(host, () => resetTaskComposition(host.config, id, {
        revision: body?.revision,
      }))
    },
  },
  {
    pattern: /^\/tasks\/([^/]+)\/preview$/,
    allow: ['GET', 'POST'],
    run: async (host, { body, params }) => {
      const preview = await readTaskPreview(host, promptId(params[0]), {
        step: typeof body?.step === 'string' ? body.step : null,
        draft: body?.draft && typeof body.draft === 'object' ? body.draft : null,
      })
      if (!preview) throw new SettingsError(404, 'TASK_NOT_FOUND', '没有这个任务')
      return preview
    },
  },
  {
    pattern: /^\/tasks\/([^/]+)$/,
    allow: ['GET'],
    run: (host, { params }) => {
      const detail = readTaskDetail(host.config, promptId(params[0]))
      if (!detail) throw new SettingsError(404, 'TASK_NOT_FOUND', '没有这个任务')
      return detail
    },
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
    pattern: /^\/prompts\/outing$/,
    allow: ['GET'],
    run: host => listOutingPrompts(host.config),
  },
  {
    pattern: /^\/prompts\/outing\/([^/]+)\/history$/,
    allow: ['GET'],
    run: (host, { params }) => readOutingPromptHistory(host.config, promptId(params[0])),
  },
  {
    pattern: /^\/prompts\/outing\/([^/]+)$/,
    allow: ['GET', 'PUT', 'DELETE'],
    run: (host, { method, body, params }) => {
      const id = promptId(params[0])
      if (method === 'GET') return readOutingPrompt(host.config, id)
      if (method === 'PUT') return promptWrite(host, () => writeOutingPrompt(host.config, id, body))
      return promptWrite(host, () => resetOutingPrompt(host.config, id))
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
  // POST 允许无 body（例如“随机”“现在出门”），PUT 仍要求显式对象。
  if (method === 'POST' && (body === undefined || body === null)) return
  if (typeof body !== 'object' || Array.isArray(body)) {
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
