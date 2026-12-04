import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createLifecycleQueue, initializeHome, reincarnate,
} from '../settings/lifecycle.js'
import { ensureHome, readHomeMarker } from '../settings/home.js'
import { REVIEW_TITLE } from '../prompts.js'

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

test('initializeHome 为未初始化路径建家、rebind，不再创建回顾任务', async t => {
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
  assert.equal(existsSync(join(home, '认识/USER.md')), true)
  assert.equal(existsSync(join(home, 'USER.md')), false)
  assert.equal(readHomeMarker(home).valid, true)
  assert.equal(runtime.rebinds, 1)
  // 0.4：不再创建回顾日程，迁移只做一次记录。
  assert.equal(schedule.created.length, 0)
  assert.equal(existsSync(join(home, 'state/migration.json')), true)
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
  assert.equal(schedule.created.length, 0)
  assert.equal(existsSync(join(newHome, 'state/migration.json')), true)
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

  // 0.4：新家不再创建回顾任务；旧家的回顾任务被清掉，用户任务保留。
  const ids = schedule.items.map(item => item.id).sort()
  assert.deepEqual(ids, ['user-task'])
  assert.equal(schedule.items.some(item => item.id === 'old-review'), false)
  assert.equal(existsSync(join(newHome, 'state/migration.json')), true)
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

test('reincarnate 默认保留旧家：oldHomeDeleted=false，旧家仍在', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const host = makeHost({ home, schedule: makeSchedule([reviewTask('old-review', home)]) })

  const result = await reincarnate(host, { newHome, confirm: '转生' })
  assert.equal(result.oldHomeDeleted, false)
  assert.equal(existsSync(home), true)
  assert.equal(existsSync(newHome), true)
  assert.equal(host.config.taHome, newHome)
})

test('reincarnate 勾选删除旧家需要“删除旧家”确认', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const host = makeHost({ home })
  const runtime = host.runtime

  await assert.rejects(
    reincarnate(host, { newHome, confirm: '转生', deleteOldHome: true }),
    error => error.status === 400 && error.code === 'DELETE_CONFIRM_REQUIRED',
  )
  assert.equal(host.config.taHome, home)
  assert.equal(runtime.stops, 0)
  assert.equal(existsSync(newHome), false)

  await assert.rejects(
    reincarnate(host, { newHome, confirm: '转生', deleteOldHome: true, deleteConfirm: '删掉' }),
    error => error.status === 400 && error.code === 'DELETE_CONFIRM_REQUIRED',
  )
  assert.equal(host.config.taHome, home)
  assert.equal(runtime.stops, 0)
})

test('reincarnate 勾选删除旧家：新家存在、旧家删除、ReMe 不参与', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const host = makeHost({ home, schedule: makeSchedule([reviewTask('old-review', home)]) })
  let remeTouched = 0
  host.resetReme = async () => { remeTouched += 1; return { reset: true, warnings: [] } }

  const result = await reincarnate(host, {
    newHome,
    confirm: '转生',
    deleteOldHome: true,
    deleteConfirm: '删除旧家',
  })
  assert.equal(result.oldHomeDeleted, true)
  assert.equal(existsSync(home), false)
  assert.equal(existsSync(newHome), true)
  assert.equal(host.config.taHome, newHome)
  assert.equal(remeTouched, 0)
  assert.equal(host.runtime.running, true)
})

test('reincarnate 删除旧家前取消并等待旧家会话', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const host = makeHost({ home })
  const canceled = []
  const waited = []
  host.ctx.agents = {
    list: () => [{
      session: { header: { cwd: home } },
      cancel(cause) { canceled.push(cause) },
      whenIdle() { waited.push(home); return Promise.resolve() },
    }],
  }

  const result = await reincarnate(host, {
    newHome,
    confirm: '转生',
    deleteOldHome: true,
    deleteConfirm: '删除旧家',
  })
  assert.equal(result.oldHomeDeleted, true)
  assert.equal(canceled.length, 1)
  assert.equal(waited.length, 1)
})

test('reincarnate 删除旧家前等待维护引擎 idle', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'old-home')
  ensureHome(home)
  const newHome = join(dir, 'new-home')
  const events = []
  const runtime = {
    running: true,
    starts: 0,
    stops: 0,
    rebinds: 0,
    start() { this.starts += 1; this.running = true; return this },
    stop() { this.stops += 1; this.running = false; events.push('stop') },
    rebind() { this.rebinds += 1; this.running = true; events.push('rebind'); return this },
    whenIdle() {
      events.push('whenIdle')
      return Promise.resolve(null)
    },
  }
  const host = makeHost({ home, runtime, schedule: makeSchedule() })
  await reincarnate(host, { newHome, confirm: '转生', deleteOldHome: true, deleteConfirm: '删除旧家' })
  // 停止 → 等待 idle → 新家 rebind；旧家删除发生在 idle 之后（旧家此时已不存在）。
  assert.ok(events.indexOf('whenIdle') < events.indexOf('rebind'))
  assert.equal(existsSync(home), false)
  assert.equal(existsSync(newHome), true)
})
