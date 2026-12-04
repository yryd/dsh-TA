import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { ROOT, dispatch } from '../src/host/settings/routes.js'
import { mountSettingsRoutes } from '../src/host/settings/http.js'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' }

function makeWorld({ createHome = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-routes-'))
  const home = join(root, 'home')
  if (createHome) ensureHome(home)
  const raw = {
    taHome: home,
    remeEndpoint: 'http://127.0.0.1:9',
    imConnectDir: join(root, 'im-connect'),
    timezone: 'Asia/Shanghai',
  }
  const config = normalizeConfig(raw)
  const warnings = []
  const logger = {
    warn: (...args) => warnings.push(args),
    info() {},
    error() {},
  }
  const ctx = {
    get: () => undefined,
    inject() {},
    effect() {},
    fiber: { entry: {} },
    logger,
  }
  const runtime = {
    running: false,
    start() { this.running = true; return this },
    stop() { this.running = false },
    rebind() { this.stop(); return this.start() },
    dispose() { this.stop() },
  }
  const lifecycle = { operation: null }
  const host = {
    ctx,
    config,
    runtime,
    lifecycle,
    queue: fn => Promise.resolve().then(fn),
    logger,
    configEditor: {
      // 模拟真实 configEditor：写回 raw 配置后 normalizeConfig 的 getter 立即看到新值。
      edit: async (entry, updater) => {
        Object.assign(raw, updater(raw))
      },
    },
  }
  return {
    root,
    home,
    config,
    host,
    ctx,
    lifecycle,
    runtime,
    warnings,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function withWorld(t, options) {
  const world = makeWorld(options)
  t.after(() => world.cleanup())
  return world
}

function mountingContext(routes) {
  const scope = {
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    effect(factory) {
      return factory()
    },
    get(name) {
      return name === 'webServer' ? scope.webServer : undefined
    },
  }
  return {
    inject(names, callback) {
      assert.deepEqual([...names], ['webServer'])
      callback(scope)
    },
    effect(factory) {
      return factory()
    },
    logger: { warn() {} },
  }
}

function mountedRoute(host) {
  const routes = []
  mountSettingsRoutes(mountingContext(routes), host.config, host)
  assert.equal(routes.length, 1, '应该注册且只注册一条设置路由')
  return routes[0]
}

function fakeRequest({ method = 'GET', url = '/', headers = {}, chunks = [] } = {}) {
  return {
    method,
    url,
    headers,
    destroyed: false,
    destroy() {
      this.destroyed = true
    },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function fakeResponse() {
  return {
    status: 0,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers ?? {}
      this.headersSent = true
      return this
    },
    end(data, callback) {
      if (data !== undefined && data !== null) this.body += String(data)
      this.writableEnded = true
      if (typeof callback === 'function') callback()
    },
  }
}

async function call(handler, options = {}) {
  const request = fakeRequest(options)
  const response = fakeResponse()
  await handler(request, response)
  let json
  try {
    json = response.body ? JSON.parse(response.body) : undefined
  } catch {
    json = undefined
  }
  return { request, response, status: response.status, json }
}

function jsonCall(method, path, body) {
  return {
    method,
    url: `${ROOT}${path}`,
    headers: { ...JSON_HEADERS },
    chunks: body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')],
  }
}

test('注册 /api/dsh-ta 前缀路由且需要登录', () => {
  const world = makeWorld()
  try {
    const route = mountedRoute(world.host)
    assert.equal(route.kind, 'prefix')
    assert.equal(route.path, '/api/dsh-ta')
    assert.equal(route.path, ROOT)
    assert.equal(route.auth, 'required')
    assert.equal(typeof route.handler, 'function')
  } finally {
    world.cleanup()
  }
})

test('注册失败只记录 warning，不向调用方抛出', () => {
  const warnings = []
  const ctx = {
    inject(names, callback) {
      callback({
        webServer: {
          register() {
            throw new Error('register 失败')
          },
        },
        effect(factory) {
          return factory()
        },
        get() {},
      })
    },
    logger: { warn: (...args) => warnings.push(args) },
  }
  const host = { ctx, config: {}, logger: ctx.logger }
  assert.doesNotThrow(() => mountSettingsRoutes(ctx, host.config, host))
  assert.equal(warnings.length, 1)
})

test('GET /status 返回 200 与统一成功包', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/status` })
  assert.equal(result.status, 200)
  assert.equal(result.response.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(result.response.headers['cache-control'], 'no-store')
  assert.equal(result.json.ok, true)
  assert.equal(typeof result.json.data, 'object')
  assert.equal(typeof result.json.data.initialized, 'boolean')
})

test('GET /persona 不需要请求体，只返回 SOUL 与 revision', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/persona` })
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.data.field, 'soul')
  assert.equal(typeof result.json.data.soul, 'string')
  assert.equal(result.json.data.user, undefined)
  assert.match(result.json.data.revision, /^sha256:[0-9a-f]{64}$/)
})

test('POST /home/init 创建新家，随后 GET /status 变为已初始化', async t => {
  const world = withWorld(t, { createHome: false })
  const route = mountedRoute(world.host)
  const target = join(world.root, 'fresh-home')
  const result = await call(route.handler, jsonCall('POST', '/home/init', { path: target }))
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.data.home, target)
  assert.equal(world.config.taHome, target)

  const status = await call(route.handler, { method: 'GET', url: `${ROOT}/status` })
  assert.equal(status.status, 200)
  assert.equal(status.json.data.initialized, true)
  assert.equal(status.json.data.homeMarked, true)
  assert.equal(status.json.data.home, target)
})

test('GET 请求忽略 body', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, {
    method: 'GET',
    url: `${ROOT}/persona`,
    headers: { 'content-type': 'text/plain' },
    chunks: [Buffer.from('这段 body 应该被忽略', 'utf8')],
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
})

test('PUT /persona 正常保存并刷新 revision', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const before = await call(route.handler, { method: 'GET', url: `${ROOT}/persona` })
  const nextSoul = `${before.json.data.soul}\n多写一句。\n`
  const result = await call(route.handler, jsonCall('PUT', '/persona', {
    field: 'soul',
    content: nextSoul,
    revision: before.json.data.revision,
  }))
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.data.soul, nextSoul)
  assert.notEqual(result.json.data.revision, before.json.data.revision)

  const after = await call(route.handler, { method: 'GET', url: `${ROOT}/persona` })
  assert.equal(after.json.data.soul, nextSoul)
})

test('PUT /persona 支持单字段保存', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const loaded = await dispatch(world.host, { method: 'GET', path: '/persona' })
  const revision = loaded.payload.data.revision

  const result = await call(route.handler, jsonCall('PUT', '/persona', {
    field: 'soul',
    content: '只改 SOUL',
    revision,
  }))
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
  assert.equal(result.json.data.field, 'soul')
  assert.equal(result.json.data.soul, '只改 SOUL')
  const after = await dispatch(world.host, { method: 'GET', path: '/persona' })
  assert.equal(after.payload.data.soul, '只改 SOUL')
})

test('PUT /persona 旧 {soul,user} 请求返回 400 并提示只改 SOUL', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, jsonCall('PUT', '/persona', {
    soul: 'x', user: 'y', soulRevision: 'r', userRevision: 'r',
  }))
  assert.equal(result.status, 400)
  assert.equal(result.json.error.code, 'PERSONA_FIELD_INVALID')
  assert.match(result.json.error.message, /SOUL/)
})

test('PUT /persona revision 不匹配返回 409 PERSONA_CONFLICT', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const current = await call(route.handler, { method: 'GET', url: `${ROOT}/persona` })
  const result = await call(route.handler, jsonCall('PUT', '/persona', {
    field: 'soul',
    content: `${current.json.data.soul}\n冲突内容。\n`,
    revision: `sha256:${'0'.repeat(64)}`,
  }))
  assert.equal(result.status, 409)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'PERSONA_CONFLICT')
})

test('PUT/POST 非 JSON content-type 返回 415', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, {
    method: 'PUT',
    url: `${ROOT}/persona`,
    headers: { 'content-type': 'text/plain' },
    chunks: [Buffer.from('{}', 'utf8')],
  })
  assert.equal(result.status, 415)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'UNSUPPORTED_MEDIA_TYPE')
})

test('JSON 解析失败返回 400', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, {
    method: 'PUT',
    url: `${ROOT}/persona`,
    headers: { ...JSON_HEADERS },
    chunks: [Buffer.from('{不是 JSON', 'utf8')],
  })
  assert.equal(result.status, 400)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'INVALID_JSON')
})

test('请求体超过 64 KiB 返回 413 并结束请求', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, {
    method: 'POST',
    url: `${ROOT}/home/init`,
    headers: { ...JSON_HEADERS },
    chunks: [Buffer.alloc(70 * 1024, 0x20)],
  })
  assert.equal(result.status, 413)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'PAYLOAD_TOO_LARGE')
  assert.equal(result.request.destroyed, true)
})

test('未知子路径返回 JSON 404', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/nope` })
  assert.equal(result.status, 404)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'NOT_FOUND')
})

test('方法不匹配返回 405 且带 Allow 头', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)

  const statusDelete = await call(route.handler, { method: 'DELETE', url: `${ROOT}/status` })
  assert.equal(statusDelete.status, 405)
  assert.equal(statusDelete.response.headers.allow, 'GET')
  assert.equal(statusDelete.json.error.code, 'METHOD_NOT_ALLOWED')

  const personaPost = await call(route.handler, jsonCall('POST', '/persona', {}))
  assert.equal(personaPost.status, 405)
  assert.equal(personaPost.response.headers.allow, 'GET, PUT')
})

test('路径末尾斜杠被忽略', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/status/` })
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
})

test('GET /integrations 汇总 reme/im', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/integrations` })
  assert.equal(result.status, 200)
  assert.equal(result.json.ok, true)
  assert.ok('reme' in result.json.data)
  assert.ok('im' in result.json.data)
  assert.equal('remeDataDir' in result.json.data, false)
})

test('POST /lifecycle/reincarnate 确认文字错误返回 400', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const newHome = join(world.root, 'home-2')
  const result = await call(route.handler, jsonCall('POST', '/lifecycle/reincarnate', {
    newHome,
    confirm: '不是转生',
  }))
  assert.equal(result.status, 400)
  assert.equal(result.json.ok, false)
  assert.equal(typeof result.json.error.code, 'string')
})

test('未知异常返回 500 INTERNAL，不泄露堆栈，并记录 warning', async t => {
  const world = withWorld(t)
  const secret = '内部堆栈秘密-marker'
  const brokenConfig = Object.create(world.config)
  Object.defineProperty(brokenConfig, 'taHome', {
    configurable: true,
    get() {
      throw new Error(secret)
    },
  })
  const brokenHost = { ...world.host, config: brokenConfig }
  const route = mountedRoute(brokenHost)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/persona` })
  assert.equal(result.status, 500)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'INTERNAL')
  assert.equal(result.json.error.message, '操作失败，请查看 Host 日志')
  assert.ok(!result.response.body.includes(secret), '响应不应包含内部错误信息')
  assert.ok(!result.response.body.includes('Error:'), '响应不应包含堆栈')
  assert.equal(world.warnings.length, 1)
})

test('dispatch 与 HTTP 共用：返回 {status, payload}', async t => {
  const world = withWorld(t)
  const result = await dispatch(world.host, { method: 'GET', path: '/persona' })
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  assert.equal(typeof result.payload.data.soul, 'string')

  const prefixed = await dispatch(world.host, { method: 'get', path: `${ROOT}/status/` })
  assert.equal(prefixed.status, 200)
  assert.equal(prefixed.payload.ok, true)
})

test('dispatch 对未知路径/方法抛 SettingsError', async t => {
  const world = withWorld(t)
  await assert.rejects(
    dispatch(world.host, { method: 'GET', path: '/nope' }),
    error => {
      assert.equal(error.status, 404)
      assert.equal(error.code, 'NOT_FOUND')
      return true
    },
  )
  await assert.rejects(
    dispatch(world.host, { method: 'PUT', path: '/status', body: {} }),
    error => {
      assert.equal(error.status, 405)
      assert.deepEqual(error.allow, ['GET'])
      return true
    },
  )
})

test('生命周期进行中拒绝 persona 写入并返回 409', async t => {
  const world = withWorld(t)
  world.host.lifecycle.operation = 'reincarnating'
  await assert.rejects(
    dispatch(world.host, {
      method: 'PUT',
      path: '/persona',
      body: { soul: 'a', user: 'b', soulRevision: 'r1', userRevision: 'r2' },
    }),
    error => {
      assert.equal(error.status, 409)
      assert.equal(error.code, 'LIFECYCLE_BUSY')
      return true
    },
  )
  world.host.lifecycle.operation = null
  const status = await dispatch(world.host, { method: 'GET', path: '/status' })
  assert.equal(status.payload.ok, true)
})

test('销毁路由已移除：POST /lifecycle/destroy 返回 404', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const result = await call(route.handler, jsonCall('POST', '/lifecycle/destroy', {
    confirm: '销毁',
  }))
  assert.equal(result.status, 404)
  assert.equal(result.json.ok, false)
  assert.equal(result.json.error.code, 'NOT_FOUND')
})

// ---------------------------------------------------------------------------
// 0.4 新增端点
// ---------------------------------------------------------------------------

test('GET/PUT /settings/address 读写称呼', async t => {
  const world = withWorld(t)
  const route = mountedRoute(world.host)
  const initial = await call(route.handler, { method: 'GET', url: `${ROOT}/settings/address` })
  assert.equal(initial.status, 200)
  assert.equal(initial.json.data.addressAs, '')

  const saved = await call(route.handler, jsonCall('PUT', '/settings/address', { addressAs: '  小禾  ' }))
  assert.equal(saved.status, 200)
  assert.equal(saved.json.data.addressAs, '小禾')
  assert.equal(world.config.addressAs, '小禾')

  const empty = await call(route.handler, jsonCall('PUT', '/settings/address', { addressAs: '' }))
  assert.equal(empty.json.data.addressAs, '')
  assert.equal(world.config.addressAs, '')
})

test('GET /soul-proposals 与 accept/reject', async t => {
  const world = withWorld(t)
  const { addSoulProposal } = await import('../src/host/records.js')
  const proposal = addSoulProposal(world.config, { text: '先问再答', reason: '减少误解' })
  const route = mountedRoute(world.host)

  const list = await call(route.handler, { method: 'GET', url: `${ROOT}/soul-proposals` })
  assert.equal(list.status, 200)
  assert.equal(list.json.data.pending, 1)
  assert.equal(list.json.data.proposals[0].id, proposal.id)

  const stale = await call(route.handler, jsonCall('POST', `/soul-proposals/${encodeURIComponent(proposal.id)}/accept`, {
    revision: `sha256:${'0'.repeat(64)}`,
  }))
  assert.equal(stale.status, 409)
  assert.equal(stale.json.error.code, 'PROPOSAL_STALE')

  const accepted = await call(route.handler, jsonCall('POST', `/soul-proposals/${encodeURIComponent(proposal.id)}/accept`, {
    revision: proposal.baseRevision,
  }))
  assert.equal(accepted.status, 200)
  assert.equal(accepted.json.data.accepted, true)
  assert.match(readFileSync(join(world.home, 'SOUL.md'), 'utf8'), /先问再答/)

  const second = addSoulProposal(world.config, { text: '不要熬夜', reason: '健康' })
  const rejected = await call(route.handler, jsonCall('POST', `/soul-proposals/${encodeURIComponent(second.id)}/reject`, {}))
  assert.equal(rejected.status, 200)
  assert.equal(rejected.json.data.proposal.status, 'rejected')
  assert.doesNotMatch(readFileSync(join(world.home, 'SOUL.md'), 'utf8'), /不要熬夜/)
})

test('POST /maintenance/run 异步返回 202，运行中返回 409', async t => {
  const world = withWorld(t)
  let calls = 0
  world.host.runtime.runMaintenanceNow = () => {
    calls += 1
    return calls === 1
      ? { started: true, runId: 'run-manual', runDate: '2026-12-04' }
      : { started: false, reason: 'running' }
  }
  const route = mountedRoute(world.host)
  const started = await call(route.handler, jsonCall('POST', '/maintenance/run', {}))
  assert.equal(started.status, 202)
  assert.equal(started.json.data.started, true)
  assert.equal(started.json.data.runId, 'run-manual')
  const busy = await call(route.handler, jsonCall('POST', '/maintenance/run', {}))
  assert.equal(busy.status, 409)
  assert.equal(busy.json.error.code, 'MAINTENANCE_NOT_STARTED')
})

test('GET /runs/latest 返回最近运行与状态', async t => {
  const world = withWorld(t)
  const { appendRun } = await import('../src/host/maintenance/runs.js')
  appendRun(world.config, { runId: 'run-1', runDate: '2026-12-04', status: 'ok', stages: [], artifacts: [] })
  const route = mountedRoute(world.host)
  const result = await call(route.handler, { method: 'GET', url: `${ROOT}/runs/latest` })
  assert.equal(result.status, 200)
  assert.equal(result.json.data.run.runId, 'run-1')
  assert.equal(result.json.data.state.lastSuccessDate ?? null, null)
})

test('POST /maintenance/run 把 forceProfile 传给运行时', async t => {
  const world = withWorld(t)
  let received = null
  world.host.runtime.runMaintenanceNow = options => {
    received = options
    return { started: true, runId: 'run-force', runDate: '2026-12-04' }
  }
  const route = mountedRoute(world.host)
  const result = await call(route.handler, jsonCall('POST', '/maintenance/run', { forceProfile: true }))
  assert.equal(result.status, 202)
  assert.deepEqual(received, { reason: 'manual', forceProfile: true })
  const plain = await call(route.handler, jsonCall('POST', '/maintenance/run', {}))
  assert.equal(plain.status, 202)
  assert.deepEqual(received, { reason: 'manual', forceProfile: false })
})

test('POST /soul-proposals/ignore-all 关闭全部待确认建议', async t => {
  const world = withWorld(t)
  const { addSoulProposal, readProposals } = await import('../src/host/records.js')
  addSoulProposal(world.config, { text: '一' })
  addSoulProposal(world.config, { text: '二' })
  const route = mountedRoute(world.host)
  const result = await call(route.handler, jsonCall('POST', '/soul-proposals/ignore-all', {}))
  assert.equal(result.status, 200)
  assert.equal(result.json.data.ignored, 2)
  assert.equal(readProposals(world.config).every(item => item.status === 'rejected'), true)
})
