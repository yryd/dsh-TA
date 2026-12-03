import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createLifecycleQueue, destroy, initializeHome, reincarnate,
} from '../settings/lifecycle.js'
import { ensureHome, readHomeMarker } from '../settings/home.js'
import { REVIEW_TITLE } from '../prompts.js'
import { resetRemeWorkspace } from '../settings/reme-maintenance.js'

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-lifecycle-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeSchedule(entries = []) {
  const items = entries.map(entry => ({ ...entry }))
  let nextId = 1
  return {
    items,
    created: [],
    async catalog() {
      return items.map(item => ({ ...item }))
    },
    async list() {
      return { items: items.map(item => ({ ...item })), total: items.length }
    },
    async create(input) {
      const entry = { id: `task-${nextId++}`, status: 'active', ...input }
      items.push(entry)
      this.created.push(entry)
      return entry
    },
    async edit(request) {
      if (request?.action !== 'delete') throw new Error(`不支持的操作：${request?.action}`)
      const index = items.findIndex(item => item.id === request.id)
      if (index < 0) return { id: request.id, deleted: false, code: 'schedule_not_found' }
      items.splice(index, 1)
      return { id: request.id, deleted: true }
    },
  }
}

function makeConfigEditor(config, { fail = false } = {}) {
  return {
    calls: 0,
    async edit(entry, change) {
      this.calls += 1
      if (fail) throw new Error('写入 profile 失败')
      this.entry = entry
      const current = { ...config }
      Object.assign(config, change(current, {}))
    },
  }
}

function makeRuntime({ running = false } = {}) {
  return {
    running,
    starts: 0,
    stops: 0,
    rebinds: 0,
    start() {
      this.starts += 1
      this.running = true
      return this
    },
    stop() {
      this.stops += 1
      this.running = false
    },
    rebind() {
      this.rebinds += 1
      this.running = true
      return this
    },
  }
}

function makeHost({
  home, runtime = makeRuntime(), schedule = makeSchedule(), workspacePaths = [],
  configEditorFail = false, extraConfig = {},
} = {}) {
  const config = {
    taHome: home,
    timezone: 'Asia/Shanghai',
    reviewScheduleEnabled: true,
    remeDataDir: '',
    remeEndpoint: 'http://127.0.0.1:2333',
    ...extraConfig,
  }
  const editor = makeConfigEditor(config, { fail: configEditorFail })
  const ctx = {
    fiber: { entry: { id: 'dsh-ta' } },
    get(name) {
      if (name === 'schedule') return schedule
      if (name === 'configEditor') return editor
      if (name === 'workspaceRegistry') {
        return { list: () => workspacePaths.map(path => ({ path })) }
      }
      return undefined
    },
  }
  const logger = { warnings: [], info() {}, warn(message) { this.warnings.push(message) } }
  return {
    ctx,
    config,
    runtime,
    lifecycle: { operation: null },
    queue: createLifecycleQueue(),
    logger,
    configEditor: editor,
  }
}

function reviewTask(id, cwd) {
  return {
    id,
    title: REVIEW_TITLE,
    status: 'active',
    target: { kind: 'new_once', create: { cwd } },
  }
}

test('initializeHome 为未初始化路径建家、rebind 并创建回顾任务', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  const schedule = makeSchedule()
  const runtime = makeRuntime()
  const host = makeHost({ home, runtime, schedule })

  const result = await initializeHome(host, { path: home })

  assert.equal(result.initialized, true)
  assert.equal(result.home, home)
  assert.equal(result.configChanged, false)
  assert.equal(host.config.taHome, home)
  assert.equal(existsSync(join(home, 'SOUL.md')), true)
  assert.equal(existsSync(join(home, 'USER.md')), true)
  assert.equal(readHomeMarker(home).valid, true)
  assert.equal(runtime.rebinds, 1)
  assert.equal(schedule.created.length, 1)
  assert.equal(schedule.created[0].title, REVIEW_TITLE)
  assert.equal(schedule.created[0].target.create.cwd, home)
})

test('initializeHome 未初始化时允许选择不同于配置的新路径并写配置', async t => {
  const dir = tempDir(t)
  const newHome = join(dir, 'new-home')
  const schedule = makeSchedule()
  const runtime = makeRuntime()
  const host = makeHost({ home: join(dir, 'old-home'), runtime, schedule })

  const result = await initializeHome(host, { path: newHome })

  assert.equal(result.configChanged, true)
  assert.equal(host.config.taHome, newHome)
  assert.equal(host.configEditor.calls, 1)
  assert.equal(host.configEditor.entry.id, 'dsh-ta')
  assert.equal(existsSync(join(newHome, 'SOUL.md')), true)
  assert.equal(runtime.rebinds, 1)
  assert.equal(schedule.created[0].target.create.cwd, newHome)
})

test('initializeHome 对已有 TA 只补标记和缺失模板，不覆盖已有文件', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'SOUL.md'), '我自己写的灵魂\n')
  writeFileSync(join(home, 'USER.md'), '我自己写的档案\n')
  assert.equal(readHomeMarker(home).exists, false)

  const runtime = makeRuntime()
  const host = makeHost({ home, runtime, schedule: makeSchedule() })
  const result = await initializeHome(host, { path: home })

  assert.equal(result.initialized, true)
  assert.equal(result.configChanged, false)
  assert.equal(readHomeMarker(home).valid, true)
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '我自己写的灵魂\n')
  assert.equal(readFileSync(join(home, 'USER.md'), 'utf8'), '我自己写的档案\n')
  assert.equal(runtime.rebinds, 0)
  assert.equal(runtime.starts, 1)
  assert.equal(runtime.running, true)
})

test('initializeHome 已初始化时拒绝换家', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const other = join(dir, 'other')
  const runtime = makeRuntime()
  const host = makeHost({ home, runtime, schedule: makeSchedule() })

  await assert.rejects(initializeHome(host, { path: other }), error => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'ALREADY_INITIALIZED')
    assert.match(error.message, /转生/)
    return true
  })
  assert.equal(existsSync(other), false)
  assert.equal(host.config.taHome, home)
  assert.equal(runtime.stops, 0)
  assert.equal(runtime.rebinds, 0)
  assert.equal(host.lifecycle.operation, null)
})

test('reincarnate 新家校验失败时不动 runtime', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const nonEmpty = join(dir, 'target')
  mkdirSync(nonEmpty, { recursive: true })
  writeFileSync(join(nonEmpty, 'keep.txt'), 'x')
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime, schedule: makeSchedule() })

  await assert.rejects(
    reincarnate(host, { newHome: nonEmpty, confirm: '转生' }),
    error => {
      assert.equal(error.status, 400)
      assert.equal(error.code, 'NEW_HOME_NOT_EMPTY')
      return true
    },
  )
  assert.equal(runtime.stops, 0)
  assert.equal(host.config.taHome, home)
  assert.equal(host.lifecycle.operation, null)
})

test('reincarnate 未初始化时返回 400', async t => {
  const dir = tempDir(t)
  const runtime = makeRuntime()
  const host = makeHost({ home: join(dir, 'missing'), runtime, schedule: makeSchedule() })

  await assert.rejects(
    reincarnate(host, { newHome: join(dir, 'new'), confirm: '转生' }),
    error => {
      assert.equal(error.status, 400)
      assert.equal(error.code, 'NOT_INITIALIZED')
      return true
    },
  )
  assert.equal(runtime.stops, 0)
})

test('reincarnate 确认文字错误时返回 400', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const runtime = makeRuntime()
  const host = makeHost({ home, runtime, schedule: makeSchedule() })

  await assert.rejects(
    reincarnate(host, { newHome: join(dir, 'new'), confirm: '转生吧' }),
    error => {
      assert.equal(error.status, 400)
      assert.equal(error.code, 'CONFIRM_REQUIRED')
      return true
    },
  )
  assert.equal(runtime.stops, 0)
})

test('reincarnate 成功：建新家、改配置、rebind、迁回顾任务，旧家保留', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const schedule = makeSchedule([
    reviewTask('old-review', home),
    { id: 'user-task', title: '喝水', status: 'active', target: { kind: 'new_once', create: { cwd: home } } },
  ])
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime, schedule })

  const result = await reincarnate(host, { newHome, confirm: '转生' })

  assert.equal(result.previousHome, home)
  assert.equal(result.home, newHome)
  assert.deepEqual(result.warnings, [])
  assert.equal(host.config.taHome, newHome)
  assert.equal(host.configEditor.calls, 1)
  assert.equal(existsSync(home), true)
  assert.equal(readHomeMarker(newHome).valid, true)
  assert.equal(existsSync(join(newHome, 'SOUL.md')), true)
  assert.equal(runtime.rebinds, 1)
  assert.equal(host.lifecycle.operation, null)

  const ids = schedule.items.map(item => item.id).sort()
  assert.deepEqual(ids, ['task-1', 'user-task'])
  const created = schedule.items.find(item => item.id === 'task-1')
  assert.equal(created.title, REVIEW_TITLE)
  assert.equal(created.target.create.cwd, newHome)
  // 旧家保留，旧回顾任务已删除。
  assert.equal(schedule.items.some(item => item.id === 'old-review'), false)
})

test('reincarnate configEditor 失败时恢复旧 runtime，并清理本次创建的新家', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime, schedule: makeSchedule(), configEditorFail: true })

  await assert.rejects(
    reincarnate(host, { newHome, confirm: '转生' }),
    error => {
      assert.equal(error.status, 500)
      assert.equal(error.code, 'REINCARNATE_FAILED')
      assert.match(error.message, /转生失败/)
      assert.match(error.message, /写入 profile 失败/)
      return true
    },
  )
  assert.equal(host.config.taHome, home)
  assert.equal(host.configEditor.calls, 1)
  assert.equal(runtime.stops, 1)
  assert.equal(runtime.starts, 1)
  assert.equal(runtime.running, true)
  // 配置没有切换，本次新建的空家被清理，旧家继续可用。
  assert.equal(existsSync(newHome), false)
  assert.equal(host.lifecycle.operation, null)
})

test('destroy 无 .ta-home 标记时拒绝且不动 runtime', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'SOUL.md'), '灵魂\n')
  writeFileSync(join(home, 'USER.md'), '档案\n')
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime, schedule: makeSchedule() })

  await assert.rejects(destroy(host, { confirm: '销毁' }), error => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'HOME_NOT_MARKED')
    return true
  })
  assert.equal(existsSync(home), true)
  assert.equal(runtime.stops, 0)
  assert.equal(host.lifecycle.operation, null)
})

test('destroy 确认文字错误时返回 400', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const runtime = makeRuntime()
  const host = makeHost({ home, runtime, schedule: makeSchedule() })

  await assert.rejects(destroy(host, { confirm: '删掉' }), error => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'CONFIRM_REQUIRED')
    return true
  })
  assert.equal(existsSync(home), true)
  assert.equal(runtime.stops, 0)
})

test('destroy 成功：删家、清回顾任务、保留用户任务，ReMe 未配置时跳过', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const other = join(dir, 'other-home')
  ensureHome(other)
  const schedule = makeSchedule([
    reviewTask('home-review', home),
    reviewTask('other-review', other),
    { id: 'user-task', title: '喝水', status: 'active', target: { kind: 'new_once', create: { cwd: home } } },
  ])
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime, schedule })

  const result = await destroy(host, { confirm: '销毁' })

  assert.equal(result.removed, true)
  assert.equal(result.home, home)
  assert.equal(existsSync(home), false)
  assert.equal(runtime.stops, 1)
  assert.equal(host.lifecycle.operation, null)
  assert.deepEqual(schedule.items.map(item => item.id).sort(), ['other-review', 'user-task'])
  assert.deepEqual(result.warnings, [])
  assert.equal(result.reme.action, 'kept')
})

test('destroy 允许家本身是工作区根，但拒绝包含其他工作区根的家', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime, schedule: makeSchedule(), workspacePaths: [home] })

  // “去找 TA”注册的是家本身；有标记的家仍然可以销毁。
  const result = await destroy(host, { confirm: '销毁' })
  assert.equal(result.removed, true)
  assert.equal(existsSync(home), false)

  const guarded = join(dir, 'guarded')
  ensureHome(guarded)
  const nested = join(guarded, 'nested-workspace')
  mkdirSync(nested, { recursive: true })
  const guardedHost = makeHost({
    home: guarded,
    runtime: makeRuntime({ running: true }),
    schedule: makeSchedule(),
    workspacePaths: [nested],
  })
  await assert.rejects(destroy(guardedHost, { confirm: '销毁' }), error => {
    assert.equal(error.status, 400)
    assert.equal(error.code, 'HOME_CONTAINS_PROTECTED')
    return true
  })
  assert.equal(existsSync(guarded), true)
})

test('reviewScheduleEnabled=false 时转生只清旧回顾任务，不创建新任务', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const schedule = makeSchedule([reviewTask('old-review', home)])
  const runtime = makeRuntime({ running: true })
  const host = makeHost({
    home,
    runtime,
    schedule,
    extraConfig: { reviewScheduleEnabled: false },
  })

  const result = await reincarnate(host, { newHome, confirm: '转生' })

  assert.equal(result.home, newHome)
  assert.equal(schedule.items.some(item => item.id === 'old-review'), false)
  assert.equal(schedule.created.length, 0)
})

test('createLifecycleQueue 串行执行，前一个失败不影响后续', async () => {
  const queue = createLifecycleQueue()
  const order = []
  const first = queue(async () => {
    order.push('a-start')
    await new Promise(resolvePromise => setTimeout(resolvePromise, 20))
    order.push('a-end')
    throw new Error('boom')
  })
  const second = queue(async () => {
    order.push('b')
    return 2
  })

  await assert.rejects(first, /boom/)
  assert.equal(await second, 2)
  assert.deepEqual(order, ['a-start', 'a-end', 'b'])
})

test('createLifecycleQueue 允许在队列任务内部再入队，不会死锁', async () => {
  const queue = createLifecycleQueue()
  const value = await queue(async () => queue(async () => 1))
  assert.equal(value, 1)
})

// ---------------------------------------------------------------------------
// ReMe 数据目录维护：全部使用临时目录和注入的 execFile / fetch，永不真的调用 docker。
// ---------------------------------------------------------------------------

function makeRemeWorkspace(t) {
  const dir = tempDir(t)
  const deployDir = join(dir, 'reme')
  const dataDir = join(deployDir, 'memory')
  mkdirSync(join(dataDir, 'session'), { recursive: true })
  writeFileSync(join(dataDir, 'session', 'dialog.jsonl'), '{}\n')
  const composeFile = join(deployDir, 'docker-compose.yml')
  writeFileSync(composeFile, 'services: {}\n')
  return { dir, deployDir, dataDir, composeFile }
}

function healthyFetch() {
  return async () => ({
    ok: true,
    async json() {
      return { answer: '🟢', metadata: { health: { healthy: true } } }
    },
  })
}

test('resetRemeWorkspace 未配置 remeDataDir 时直接跳过', async () => {
  const result = await resetRemeWorkspace({ config: { remeDataDir: '' } })
  assert.equal(result.skipped, true)
  assert.equal(result.reset, false)
  assert.equal(result.reason, 'not-configured')
  assert.deepEqual(result.warnings, [])
})

test('resetRemeWorkspace 相对路径不执行任何操作', async () => {
  const result = await resetRemeWorkspace({ config: { remeDataDir: 'TATA/reme/memory' } })
  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'invalid-path')
  assert.match(result.warnings[0], /绝对路径/)
})

test('resetRemeWorkspace 目录不存在时跳过', async t => {
  const dir = tempDir(t)
  const result = await resetRemeWorkspace({ config: { remeDataDir: join(dir, 'missing') } })
  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'missing')
})

test('resetRemeWorkspace 不像 ReMe workspace 时 warning 且不删除', async t => {
  const dir = tempDir(t)
  const dataDir = join(dir, 'random')
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'notes.txt'), 'keep\n')

  const result = await resetRemeWorkspace({ config: { remeDataDir: dataDir } })

  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'not-workspace')
  assert.match(result.warnings[0], /不像 ReMe workspace/)
  assert.equal(existsSync(join(dataDir, 'notes.txt')), true)
})

test('resetRemeWorkspace 找不到 docker-compose.yml 时 warning 且不删除', async t => {
  const dir = tempDir(t)
  const dataDir = join(dir, 'memory')
  mkdirSync(join(dataDir, 'daily'), { recursive: true })

  const result = await resetRemeWorkspace({ config: { remeDataDir: dataDir } })

  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'compose-missing')
  assert.match(result.warnings[0], /docker-compose\.yml/)
  assert.equal(existsSync(join(dataDir, 'daily')), true)
})

test('resetRemeWorkspace 拒绝受保护目录内部的路径', async t => {
  const dir = tempDir(t)
  const dataDir = join(dir, 'memory')
  mkdirSync(join(dataDir, 'session'), { recursive: true })
  const ctx = {
    get(name) {
      return name === 'workspaceRegistry' ? { list: () => [{ path: dir }] } : undefined
    },
  }

  const result = await resetRemeWorkspace({ config: { remeDataDir: dataDir }, ctx })

  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'unsafe-path')
  assert.match(result.warnings[0], /受保护目录/)
  assert.equal(existsSync(join(dataDir, 'session')), true)
})

test('resetRemeWorkspace 停止服务失败时 warning 且不删除目录（模拟 docker 不可用）', async t => {
  const { dataDir } = makeRemeWorkspace(t)
  const calls = []
  const execFile = async (file, args) => {
    calls.push({ file, args })
    throw new Error('spawn docker ENOENT')
  }

  const result = await resetRemeWorkspace({
    config: { remeDataDir: dataDir, remeEndpoint: 'http://127.0.0.1:2333' },
    execFile,
  })

  assert.equal(result.skipped, true)
  assert.equal(result.reason, 'stop-failed')
  assert.match(result.warnings[0], /停止 ReMe 服务失败/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, 'docker')
  assert.equal(existsSync(join(dataDir, 'session', 'dialog.jsonl')), true)
})

test('resetRemeWorkspace 通过注入的 execFile 完成 down、删目录重建、up 和健康检查', async t => {
  const { deployDir, dataDir, composeFile } = makeRemeWorkspace(t)
  const calls = []
  const execFile = async (file, args, options) => {
    calls.push({ file, args, cwd: options?.cwd, timeout: options?.timeout })
    return { stdout: '', stderr: '' }
  }
  const healthCalls = []
  const fetchImpl = async (url, options) => {
    healthCalls.push({ url, method: options?.method })
    return healthyFetch()(url, options)
  }

  const result = await resetRemeWorkspace({
    config: { remeDataDir: dataDir, remeEndpoint: 'http://127.0.0.1:2333/' },
    execFile,
    fetchImpl,
  })

  assert.equal(result.skipped, false)
  assert.equal(result.reset, true)
  assert.equal(result.health, 'healthy')
  assert.deepEqual(result.warnings, [])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].args, ['compose', '-f', composeFile, 'down'])
  assert.deepEqual(calls[1].args, ['compose', '-f', composeFile, 'up', '-d'])
  for (const call of calls) {
    assert.equal(call.file, 'docker')
    assert.equal(call.cwd, deployDir)
    assert.equal(call.timeout, 60_000)
  }
  // 目录被清空并重建，原来的 session 文件不再存在。
  assert.equal(existsSync(dataDir), true)
  assert.equal(existsSync(join(dataDir, 'session', 'dialog.jsonl')), false)
  assert.equal(healthCalls.length, 1)
  assert.equal(healthCalls[0].url, 'http://127.0.0.1:2333/health_check')
  assert.equal(healthCalls[0].method, 'POST')
})

test('resetRemeWorkspace 健康检查不通过时仍返回 reset 和 warning', async t => {
  const { dataDir } = makeRemeWorkspace(t)
  const result = await resetRemeWorkspace({
    config: { remeDataDir: dataDir, remeEndpoint: 'http://127.0.0.1:2333' },
    execFile: async () => ({ stdout: '', stderr: '' }),
    fetchImpl: async () => ({ ok: false, async json() { return {} } }),
    healthTimeoutMs: 15,
    healthIntervalMs: 5,
  })

  assert.equal(result.reset, true)
  assert.equal(result.health, 'unhealthy')
  assert.match(result.warnings.join('\n'), /健康检查/)
})

test('initializeHome 接管非空非 TA 目录需要显式确认', async t => {
  const dir = tempDir(t)
  const target = join(dir, 'occupied')
  mkdirSync(target)
  writeFileSync(join(target, 'notes.txt'), 'keep\n')
  const host = makeHost({ home: join(dir, 'unused') })

  await assert.rejects(
    initializeHome(host, { path: target }),
    error => error.status === 400 && error.code === 'ADOPT_CONFIRM_REQUIRED',
  )
  assert.equal(existsSync(join(target, 'SOUL.md')), false)

  const result = await initializeHome(host, { path: target, confirmAdopt: true })
  assert.equal(result.adopted, true)
  assert.equal(readFileSync(join(target, 'notes.txt'), 'utf8'), 'keep\n')
  assert.equal(readHomeMarker(target).valid, true)
})

test('生命周期进行中拒绝并发转生、销毁和初始化', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const host = makeHost({ home })
  host.lifecycle.operation = 'reincarnating'

  await assert.rejects(
    reincarnate(host, { newHome: join(dir, 'next'), confirm: '转生' }),
    error => error.status === 409 && error.code === 'LIFECYCLE_BUSY',
  )
  await assert.rejects(
    destroy(host, { confirm: '销毁' }),
    error => error.status === 409 && error.code === 'LIFECYCLE_BUSY',
  )
  await assert.rejects(
    initializeHome(host, { path: join(dir, 'another') }),
    error => error.status === 409 && error.code === 'LIFECYCLE_BUSY',
  )
  assert.equal(existsSync(home), true)
  assert.equal(existsSync(join(dir, 'next')), false)
})

test('resetRemeWorkspace 拒绝与 TA 家重叠的数据目录', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const dataDir = join(home, 'memory')
  mkdirSync(join(dataDir, 'session'), { recursive: true })

  const inside = await resetRemeWorkspace({
    config: { remeDataDir: dataDir },
    taHome: home,
  })
  assert.equal(inside.skipped, true)
  assert.equal(inside.reason, 'unsafe-path')
  assert.match(inside.warnings.join('\n'), /TA 的家/)

  const ancestor = await resetRemeWorkspace({
    config: { remeDataDir: dir },
    taHome: home,
  })
  assert.equal(ancestor.skipped, true)
  assert.equal(ancestor.reason, 'unsafe-path')
})

test('destroy 前取消并等待当前家的运行中会话', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const host = makeHost({ home })
  const canceled = []
  const waited = []
  host.ctx.agents = {
    list: () => [{
      session: { header: { cwd: home } },
      cancel(cause) { canceled.push(cause) },
      whenIdle() { waited.push(home); return Promise.resolve() },
    }, {
      session: { header: { cwd: join(dir, 'other') } },
      cancel() { throw new Error('不该取消其他家的会话') },
      whenIdle() { throw new Error('不该等待其他家的会话') },
    }],
  }

  const result = await destroy(host, { confirm: '销毁' })
  assert.equal(result.removed, true)
  assert.equal(canceled.length, 1)
  assert.equal(canceled[0].kind, 'hook')
  assert.equal(waited.length, 1)
  assert.equal(existsSync(home), false)
})

test('destroy 默认保留长期记忆：即使配置了 ReMe 目录也不调用重置', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const host = makeHost({ home, extraConfig: { remeDataDir: join(dir, 'memory') } })
  let called = 0
  host.resetReme = async () => { called += 1; return { reset: true, warnings: [] } }

  const result = await destroy(host, { confirm: '销毁' })
  assert.equal(result.removed, true)
  assert.equal(result.reme.action, 'kept')
  assert.equal(called, 0)
})

test('destroy 选择清空长期记忆时调用 ReMe 维护并返回 cleared', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const host = makeHost({ home, extraConfig: { remeDataDir: join(dir, 'memory') } })
  const calls = []
  host.resetReme = async options => {
    calls.push(options)
    return { skipped: false, reset: true, reason: null, health: 'healthy', warnings: [] }
  }

  const result = await destroy(host, {
    confirm: '销毁',
    removeRemeMemory: true,
    memoryConfirm: '清空记忆',
  })
  assert.equal(result.removed, true)
  assert.equal(result.reme.action, 'cleared')
  assert.equal(result.reme.health, 'healthy')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].taHome, home)
})

test('destroy 要清空记忆但未配置目录或确认词错误时拒绝，且不动 runtime', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  ensureHome(home)
  const runtime = makeRuntime({ running: true })
  const host = makeHost({ home, runtime })

  await assert.rejects(
    destroy(host, { confirm: '销毁', removeRemeMemory: true, memoryConfirm: '清空记忆' }),
    error => error.status === 400 && error.code === 'REME_DIR_NOT_CONFIGURED',
  )
  assert.equal(existsSync(home), true)
  assert.equal(runtime.stops, 0)

  const configured = makeHost({ home, runtime: makeRuntime({ running: true }), extraConfig: { remeDataDir: join(dir, 'memory') } })
  await assert.rejects(
    destroy(configured, { confirm: '销毁', removeRemeMemory: true, memoryConfirm: '删掉' }),
    error => error.status === 400 && error.code === 'MEMORY_CONFIRM_REQUIRED',
  )
  assert.equal(existsSync(home), true)
  assert.equal(configured.runtime.stops, 0)
})
