import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { readStatus } from '../src/host/settings/status.js'
import { writeHomeMarker } from '../src/host/settings/home.js'
import { PERSONA_BUDGETS } from '../src/host/settings/defaults.js'

/** 不可达地址：连接会立刻被拒绝，用来模拟 ReMe 未启动。 */
const UNREACHABLE = 'http://127.0.0.1:1'

/** 每个用例一个临时 TA 家，绝不读取真实 ~/TATA。 */
function fixture(t, { soul = '# 我是谁\n测试人格', user = '# 关于你\n测试档案', marked = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-status-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'SOUL.md'), soul)
  mkdirSync(join(home, '认识'), { recursive: true })
  writeFileSync(join(home, '认识/USER.md'), user)
  if (marked) writeHomeMarker(home)
  const config = { taHome: home, remeEndpoint: UNREACHABLE, imConnectDir: join(root, 'im') }
  return { root, home, config }
}

/** 本地临时 ReMe：只在测试进程内监听随机端口，不替换全局 fetch。 */
async function startReme(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const close = () => new Promise(resolve => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
  t.after(close)
  const { port } = server.address()
  return { endpoint: `http://127.0.0.1:${port}`, close }
}

/** 目录快照，用于断言 readStatus 没有写任何文件。 */
function snapshot(dir) {
  const files = {}
  const walk = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) walk(path)
      else files[relative(dir, path)] = readFileSync(path, 'utf8')
    }
  }
  walk(dir)
  return files
}

test('状态从文件和配置派生，且不写任何文件', async t => {
  const { root, home, config } = fixture(t, { soul: '人格文本', user: '用户文本' })
  mkdirSync(join(home, 'diary'))
  writeFileSync(join(home, 'diary', '2026-12-01.md'), '一')
  writeFileSync(join(home, 'diary', '2026-12-02.md'), '二')
  writeFileSync(join(home, 'diary', '2026-12-03.md'), '三')
  writeFileSync(join(home, 'diary', '不是日记.txt'), '忽略')
  writeFileSync(join(home, 'MEMORY.md'), '印象')
  mkdirSync(join(home, 'self'))
  writeFileSync(join(home, 'self', '我.md'), '自述')

  const requests = []
  const reme = await startReme(t, (request, response) => {
    requests.push({ method: request.method, url: request.url })
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({
      answer: '✅ ReMe v0.4.2.3 - healthy',
      success: true,
      metadata: { health: { healthy: true } },
    }))
  })
  config.remeEndpoint = reme.endpoint

  const before = snapshot(root)
  const status = await readStatus({ ctx: {}, config, lifecycle: { operation: null } })
  assert.deepEqual(snapshot(root), before)

  assert.deepEqual(requests, [{ method: 'POST', url: '/health_check' }])
  assert.equal(status.initialized, true)
  assert.equal(status.lifecycle, 'initialized')
  assert.equal(status.home, home)
  assert.equal(status.homeMarked, true)
  assert.equal(status.writable, true)
  assert.equal(status.existing, true)
  assert.equal(status.core.soul.exists, true)
  assert.equal(status.core.soul.chars, '人格文本'.length)
  assert.equal(status.core.user.exists, true)
  assert.equal(status.core.user.chars, '用户文本'.length)
  assert.deepEqual(status.generated, { diaryCount: 3, latestDiary: '2026-12-03' })
  assert.equal(status.maintenance.enabled, false)
  assert.equal(typeof status.timezone, 'string')
  assert.equal(status.timezoneExplicit, false)
  assert.equal(status.reme.state, 'connected')
  assert.equal(status.reme.endpoint, reme.endpoint)
  assert.equal('message' in status.reme, false)
  assert.equal(Number.isNaN(Date.parse(status.reme.checkedAt)), false)
  assert.equal(status.im.installed, false)
  assert.equal(status.im.compatible, false)
  assert.deepEqual(status.im.accounts, [])
  assert.equal(status.im.mode, 'owner')
  assert.equal(Number.isNaN(Date.parse(status.updatedAt)), false)
})

test('空人设或家不存在时派生为 uninitialized', async t => {
  const { root, config } = fixture(t, { soul: '', user: '', marked: false })
  const empty = await readStatus({ config, lifecycle: {} })
  assert.equal(empty.initialized, false)
  assert.equal(empty.lifecycle, 'uninitialized')
  assert.equal(empty.existing, true)
  assert.equal(empty.homeMarked, false)
  assert.equal(empty.writable, true)
  assert.equal(empty.core.soul.exists, false)
  assert.deepEqual(empty.generated, { diaryCount: 0, latestDiary: null })

  const missingHome = join(root, 'missing-home')
  config.taHome = missingHome
  const missing = await readStatus({ config, lifecycle: {} })
  assert.equal(missing.initialized, false)
  assert.equal(missing.lifecycle, 'uninitialized')
  assert.equal(missing.existing, false)
  assert.equal(missing.homeMarked, false)
  assert.equal(missing.writable, false)
  assert.equal(missing.generated.diaryCount, 0)
  // 状态派生不能顺手创建家目录。
  assert.equal(existsSync(missingHome), false)
})

test('家已标记但人设为空时仍视为已初始化', async t => {
  const { config } = fixture(t, { soul: '', user: '', marked: true })
  const status = await readStatus({ config, lifecycle: {} })
  assert.equal(status.initialized, true)
  assert.equal(status.lifecycle, 'initialized')
  assert.equal(status.existing, true)
  assert.equal(status.homeMarked, true)
  assert.equal(status.core.soul.exists, false)
  assert.equal(status.core.user.exists, false)
})

test('lifecycle.operation 覆盖派生的 lifecycle 字段', async t => {
  const { config } = fixture(t)
  assert.equal((await readStatus({ config, lifecycle: { operation: 'reincarnating' } })).lifecycle, 'reincarnating')
  assert.equal((await readStatus({ config, lifecycle: { operation: 'reincarnating' } })).lifecycle, 'reincarnating')
  assert.equal((await readStatus({ config, lifecycle: { operation: null } })).lifecycle, 'initialized')
})

test('ReMe 健康检查兼容三种响应，失败降级为 disconnected / error', async t => {
  const { config } = fixture(t)
  let mode = { success: true }
  const reme = await startReme(t, (request, response) => {
    if (mode.status) {
      response.statusCode = mode.status
      response.end(mode.body)
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(mode))
  })
  config.remeEndpoint = reme.endpoint

  const connectedStates = []
  for (const payload of [
    { success: true },
    { metadata: { health: { healthy: true } } },
    { answer: '✅ ReMe v0.4.2.3 - healthy' },
    { answer: '健康', success: true, metadata: { health: { healthy: true } } },
  ]) {
    mode = payload
    connectedStates.push((await readStatus({ config })).reme.state)
  }
  assert.deepEqual(connectedStates, ['connected', 'connected', 'connected', 'connected'])

  mode = { success: false, error: '组件未就绪' }
  const unhealthy = await readStatus({ config })
  assert.equal(unhealthy.reme.state, 'error')
  assert.match(unhealthy.reme.message, /组件未就绪/)

  mode = { status: 500, body: 'boom' }
  const httpError = await readStatus({ config })
  assert.equal(httpError.reme.state, 'error')
  assert.match(httpError.reme.message, /HTTP 500/)

  mode = { status: 200, body: 'not json' }
  const badJson = await readStatus({ config })
  assert.equal(badJson.reme.state, 'error')
  assert.match(badJson.reme.message, /JSON/)

  // 关掉服务模拟未启动：必须是 disconnected，且不抛错。
  await reme.close()
  const offline = await readStatus({ config })
  assert.equal(offline.reme.state, 'disconnected')
  assert.equal(typeof offline.reme.message, 'string')
  assert.equal(Number.isNaN(Date.parse(offline.reme.checkedAt)), false)
  // 未连接不影响其他状态。
  assert.equal(offline.initialized, true)
})

test('IM 检测结果并入状态', async t => {
  const { home, config } = fixture(t)
  mkdirSync(config.imConnectDir, { recursive: true })
  writeFileSync(join(config.imConnectDir, 'channels.json'), JSON.stringify({
    version: 2,
    channels: {
      feishu_abc: {
        id: 'feishu_abc',
        platform: 'feishu',
        name: '塔塔',
        cwd: home,
        agentPreset: 'ta',
        privateAccess: 'approved',
        groupAccess: 'disabled',
        enabled: true,
        config: { appSecret: 'SECRET' },
      },
    },
  }))
  writeFileSync(join(config.imConnectDir, 'sessions.json'), JSON.stringify({
    'feishu_abc:dm:oc_1': { channel: 'feishu_abc', sessionId: 's-1' },
  }))
  const status = await readStatus({ config, lifecycle: {} })
  assert.equal(status.im.installed, true)
  assert.equal(status.im.compatible, true)
  assert.equal(status.im.accounts.length, 1)
  assert.equal(status.im.accounts[0].bound, true)
  assert.equal(JSON.stringify(status.im).includes('SECRET'), false)
})

test('未配置 home 时不读取本地 state，也不报默认地址', async t => {
  const status = await readStatus({ ctx: {}, config: { taHome: '', remeEndpoint: '', imConnectDir: '/nonexistent', maintenanceEnabled: true }, lifecycle: {} })
  assert.equal(status.home, '')
  assert.equal(status.initialized, false)
  assert.equal(status.existing, false)
  assert.equal(status.maintenance.enabled, true)
  assert.equal(status.maintenance.lastRun, null)
  assert.equal(status.reme.state, 'unconfigured')
  assert.equal(status.im.state, 'not-configured')
  assert.match(status.timezone, /\S+/)
})
