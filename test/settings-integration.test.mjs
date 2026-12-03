/**
 * 独立验收：设置页 + 生命周期的端到端集成测试。
 *
 * 与各模块单测不同，这里只从真实 settings/routes.js 的 dispatch() 进入：
 *   - 真实 home / persona / status / lifecycle / schedule 模块（不 stub 路由）
 *   - 真实 normalizeConfig({ taHome, ... })（taHome 是 volatile getter）
 *   - fake ctx（get('schedule') / get('configEditor') / workspaceRegistry /
 *     fiber.entry / agentPresets / logger）
 *   - fake configEditor（写回 raw，让 volatile getter 立即看到新家）
 *   - fake runtime（记录 start/stop/rebind 顺序和当时的 taHome）
 *   - 内存 schedule（识别回顾任务、保留用户任务）
 *
 * 安全：进程 HOME 指向 mkdtemp 沙箱，所有临时目录都在沙箱内；不读取、不写
 * 真实 ~/TATA 或 ~/.dsh。测试结束恢复 HOME 并清理沙箱。
 */

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../config.js'
import {
  DEFAULT_SOUL_TEMPLATE, DEFAULT_USER_TEMPLATE, HOME_MARKER,
} from '../settings/defaults.js'
import { createLifecycleQueue } from '../settings/lifecycle.js'
import { REVIEW_TITLE } from '../prompts.js'
import { dispatch } from '../settings/routes.js'

// ---------------------------------------------------------------------------
// 宿主沙箱：HOME 指向临时目录，确保 ~/.dsh 不会被任何代码路径创建或写入。
// ---------------------------------------------------------------------------

const ORIGINAL_HOME = process.env.HOME
const SANDBOX_HOME = mkdtempSync(join(tmpdir(), 'dsh-ta-integration-home-'))
process.env.HOME = SANDBOX_HOME

after(() => {
  // 所有用例跑完后确认没有任何代码在沙箱 HOME 下创建 ~/.dsh。
  assert.equal(existsSync(join(SANDBOX_HOME, '.dsh')), false, '测试期间不得写入 ~/.dsh')
  if (ORIGINAL_HOME === undefined) delete process.env.HOME
  else process.env.HOME = ORIGINAL_HOME
  rmSync(SANDBOX_HOME, { recursive: true, force: true })
})

const REVIEW_PROMPT_MARKER = '23:00'
const USER_TASK = {
  id: 'user-task',
  title: '喝水提醒',
  status: 'active',
  target: { kind: 'new_once', create: { cwd: '/tmp/elsewhere' } },
}

// ---------------------------------------------------------------------------
// fake 依赖
// ---------------------------------------------------------------------------

function makeLogger() {
  const warnings = []
  return {
    warnings,
    info() {},
    warn(...args) { warnings.push(args) },
    error() {},
    debug() {},
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * 内存 schedule：只实现 schedule.js 用到的 catalog/create/edit/list。
 * 回顾任务由 create() 记录，用户任务由 initial 注入；edit 只支持 delete。
 */
function makeSchedule(initial = []) {
  const items = initial.map(clone)
  const created = []
  let nextId = 1
  return {
    items,
    created,
    async catalog() {
      return items.map(clone)
    },
    async list() {
      const active = items.filter(item => item.status !== 'ended')
      return { items: active.map(clone), total: active.length }
    },
    async create(input) {
      if (this.createError) throw this.createError
      const entry = { id: `review-${nextId++}`, status: 'active', ...clone(input) }
      items.push(entry)
      created.push(entry)
      return clone(entry)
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

/** 模拟 configEditor：把 updater 的结果写回 raw，volatile getter 立即生效。 */
function makeConfigEditor(raw, { fail = false } = {}) {
  const calls = []
  return {
    calls,
    fail,
    async edit(entry, updater) {
      calls.push({ entry, rawSnapshot: clone(raw) })
      if (this.fail) throw new Error('模拟写入 profile 失败')
      Object.assign(raw, updater({ ...raw }))
    },
  }
}

/** 模拟 RuntimeManager：记录每次 start/stop/rebind 以及当时的 taHome。 */
function makeRuntime(getHome) {
  const calls = []
  return {
    calls,
    running: false,
    start() {
      calls.push({ op: 'start', home: getHome() })
      this.running = true
      return this
    },
    stop() {
      calls.push({ op: 'stop', home: getHome() })
      this.running = false
    },
    rebind() {
      calls.push({ op: 'rebind', home: getHome() })
      this.stop()
      return this.start()
    },
  }
}

function createWorld(t, { initialSchedule = [], reviewScheduleEnabled = true } = {}) {
  const root = mkdtempSync(join(SANDBOX_HOME, 'world-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const raw = {
    taHome: join(root, 'configured-home'),
    remeEndpoint: 'http://127.0.0.1:1', // 不可达回环地址：不触碰真实 ReMe
    remeDataDir: '',
    imConnectDir: join(root, 'im-connect'),
    timezone: 'Asia/Shanghai',
    reviewScheduleEnabled,
  }
  const config = normalizeConfig(raw)
  const schedule = makeSchedule(initialSchedule)
  const logger = makeLogger()
  const editor = makeConfigEditor(raw)
  const runtime = makeRuntime(() => config.taHome)
  const state = {
    workspacePaths: [],
    entry: { id: 'dsh-ta', name: 'dsh-ta' },
  }
  const ctx = {
    fiber: { entry: state.entry },
    agentPresets: { presetForSession: () => 'ta' },
    logger,
    get(name) {
      if (name === 'schedule') return schedule
      if (name === 'configEditor') return editor
      if (name === 'workspaceRegistry') {
        return { list: () => state.workspacePaths.map(path => ({ path })) }
      }
      return undefined
    },
  }
  const host = {
    ctx,
    config,
    runtime,
    lifecycle: { operation: null },
    queue: createLifecycleQueue(),
    logger,
    configEditor: editor,
  }
  return { root, raw, config, schedule, logger, editor, runtime, state, ctx, host }
}

// ---------------------------------------------------------------------------
// 断言辅助
// ---------------------------------------------------------------------------

async function call(host, method, path, body) {
  return dispatch(host, { method, path, body })
}

async function callOk(host, method, path, body) {
  const result = await call(host, method, path, body)
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  return result.payload.data
}

async function expectSettingsError(promise, status, code) {
  await assert.rejects(promise, error => {
    assert.equal(error.name, 'SettingsError')
    assert.equal(error.status, status)
    assert.equal(error.code, code)
    return true
  })
}

function readHomeFile(home, name) {
  return readFileSync(join(home, name), 'utf8')
}

function reviewTasks(schedule) {
  return schedule.items.filter(item => item.title === REVIEW_TITLE)
}

/** 断言每个回顾任务都由真实模板创建（防止测试空跑）。 */
function assertReviewTask(entry, cwd) {
  assert.equal(entry.title, REVIEW_TITLE)
  assert.equal(entry.status, 'active')
  assert.deepEqual(entry.target.kind, 'new_once')
  assert.equal(entry.target.create.cwd, cwd)
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

test('完整生命周期：未初始化 → 初始化 → 人设 revision → 转生 → 销毁', async t => {
  const world = createWorld(t, { initialSchedule: [clone(USER_TASK)] })
  const { host, config, runtime, schedule, editor, root } = world
  const home = join(root, 'ta-home')
  const newHome = join(root, 'ta-home-2')
  const otherReview = {
    id: 'other-review',
    title: REVIEW_TITLE,
    status: 'active',
    target: { kind: 'new_once', create: { cwd: join(root, 'other-home') } },
  }
  schedule.items.push(otherReview)

  // 1. 初始状态：配置里的家不存在 → 未初始化。
  const initial = await callOk(host, 'GET', '/status')
  assert.equal(initial.initialized, false)
  assert.equal(initial.lifecycle, 'uninitialized')
  assert.equal(initial.existing, false)
  assert.equal(initial.homeMarked, false)
  assert.equal(initial.home, join(root, 'configured-home'))
  assert.equal(initial.persona.soul, false)
  assert.equal(initial.persona.user, false)

  // 2. 初始化：请求路径与配置不同 → 建家、写模板、改配置、rebind、建回顾任务。
  const init = await callOk(host, 'POST', '/home/init', { path: home })
  assert.equal(init.initialized, true)
  assert.equal(init.home, home)
  assert.equal(init.created, true)
  assert.equal(init.configChanged, true)
  assert.equal(init.marked, true)
  assert.deepEqual(init.createdFiles.sort(), ['SOUL.md', 'USER.md'].sort())
  assert.equal(config.taHome, home, 'config.taHome 必须由 configEditor 更新')
  assert.equal(editor.calls.length, 1)
  assert.equal(editor.calls[0].entry, world.state.entry)

  assert.equal(existsSync(join(home, HOME_MARKER)), true)
  assert.deepEqual(JSON.parse(readHomeFile(home, HOME_MARKER)).version, 1)
  assert.equal(readHomeFile(home, 'SOUL.md'), DEFAULT_SOUL_TEMPLATE)
  assert.equal(readHomeFile(home, 'USER.md'), DEFAULT_USER_TEMPLATE)
  for (const dir of ['diary', 'notes', '认识', 'outings', 'inbox', 'state']) {
    assert.equal(existsSync(join(home, dir)), true, `初始化应创建标准目录 ${dir}`)
  }
  assert.deepEqual(runtime.calls, [
    { op: 'rebind', home },
    { op: 'stop', home },
    { op: 'start', home },
  ])
  assert.equal(runtime.running, true)
  assert.equal(schedule.created.length, 1)
  assertReviewTask(schedule.created[0], home)

  const ready = await callOk(host, 'GET', '/status')
  assert.equal(ready.initialized, true)
  assert.equal(ready.lifecycle, 'initialized')
  assert.equal(ready.home, home)
  assert.equal(ready.homeMarked, true)
  assert.equal(ready.writable, true)
  assert.equal(ready.persona.soul, true)
  assert.equal(ready.persona.user, true)
  assert.equal(ready.persona.soulChars, DEFAULT_SOUL_TEMPLATE.length)
  assert.equal(host.lifecycle.operation, null)

  // 3. 人设：GET 拿 revision → PUT 成功 → 旧 revision 返回 409 且不覆盖。
  const loaded = await callOk(host, 'GET', '/persona')
  assert.equal(loaded.soul, DEFAULT_SOUL_TEMPLATE)
  assert.equal(loaded.user, DEFAULT_USER_TEMPLATE)
  assert.match(loaded.soulRevision, /^sha256:[0-9a-f]{64}$/)
  assert.match(loaded.userRevision, /^sha256:[0-9a-f]{64}$/)

  const nextSoul = '# 我是谁\n\n我是独立验收里的 TA。\n'
  const nextUser = '# 关于你\n\n- 称呼：验收者\n'
  const saved = await callOk(host, 'PUT', '/persona', {
    soul: nextSoul,
    user: nextUser,
    soulRevision: loaded.soulRevision,
    userRevision: loaded.userRevision,
  })
  assert.equal(saved.soul, nextSoul)
  assert.equal(saved.user, nextUser)
  assert.notEqual(saved.soulRevision, loaded.soulRevision)
  assert.equal(readHomeFile(home, 'SOUL.md'), nextSoul)
  assert.equal(readHomeFile(home, 'USER.md'), nextUser)

  await expectSettingsError(call(host, 'PUT', '/persona', {
    soul: `${nextSoul}\n旧页面写入的内容\n`,
    user: nextUser,
    soulRevision: loaded.soulRevision, // 旧 revision：模拟另一个设置页
    userRevision: loaded.userRevision,
  }), 409, 'PERSONA_CONFLICT')
  // 冲突保存绝不能覆盖磁盘内容。
  assert.equal(readHomeFile(home, 'SOUL.md'), nextSoul)
  const afterConflict = await callOk(host, 'GET', '/status')
  assert.equal(afterConflict.persona.soulChars, nextSoul.length)
  assert.equal(afterConflict.persona.userChars, nextUser.length)

  // 4. 转生：新家建立、旧家保留、配置切换、stop 先于 start、回顾任务迁移。
  const callsBeforeReincarnate = runtime.calls.length
  const reincarnated = await callOk(host, 'POST', '/lifecycle/reincarnate', {
    newHome,
    confirm: '转生',
  })
  assert.equal(reincarnated.previousHome, home)
  assert.equal(reincarnated.home, newHome)
  assert.deepEqual(reincarnated.warnings, [])
  assert.equal(config.taHome, newHome)
  assert.equal(config.remeEndpoint, 'http://127.0.0.1:1', '转生必须保留 ReMe 地址')
  assert.equal(editor.calls.length, 2)

  assert.equal(existsSync(newHome), true)
  assert.deepEqual(JSON.parse(readHomeFile(newHome, HOME_MARKER)).version, 1)
  // 转生不复制旧人设：新家是默认模板。
  assert.equal(readHomeFile(newHome, 'SOUL.md'), DEFAULT_SOUL_TEMPLATE)
  assert.equal(readHomeFile(newHome, 'USER.md'), DEFAULT_USER_TEMPLATE)
  // 旧家、旧内容原样保留。
  assert.equal(existsSync(home), true)
  assert.equal(readHomeFile(home, 'SOUL.md'), nextSoul)
  assert.equal(readHomeFile(home, 'USER.md'), nextUser)

  const reincarnateCalls = runtime.calls.slice(callsBeforeReincarnate)
  const stopIndexOfOld = reincarnateCalls.findIndex(item => item.op === 'stop' && item.home === home)
  const startIndexOfNew = reincarnateCalls.findIndex(item => item.op === 'start' && item.home === newHome)
  assert.ok(stopIndexOfOld >= 0, '转生必须先停止旧家的 runtime')
  assert.ok(startIndexOfNew > stopIndexOfOld, '新 runtime 必须在旧 runtime 停止之后启动')
  assert.equal(runtime.running, true)
  assert.equal(host.lifecycle.operation, null)

  // 旧回顾任务删除、新回顾任务创建、用户任务与其他家的任务保留。
  assert.equal(schedule.items.some(item => item.id === USER_TASK.id), true)
  assert.equal(schedule.items.some(item => item.id === otherReview.id), true)
  const reviewsAfterReincarnate = reviewTasks(schedule)
  const currentHomeReviews = reviewsAfterReincarnate.filter(
    item => item.target.create.cwd === newHome,
  )
  assert.equal(currentHomeReviews.length, 1)
  assertReviewTask(currentHomeReviews[0], newHome)
  assert.equal(
    reviewsAfterReincarnate.some(item => item.target.create.cwd === home),
    false,
    '旧家的回顾任务必须被删除',
  )
  // 其他家的回顾任务不能被误删。
  assert.equal(
    reviewsAfterReincarnate.filter(item => item.target.create.cwd === join(root, 'other-home')).length,
    1,
  )

  const statusAfterReincarnate = await callOk(host, 'GET', '/status')
  assert.equal(statusAfterReincarnate.home, newHome)
  assert.equal(statusAfterReincarnate.initialized, true)

  // 5. 销毁：删新家、清回顾任务、保留用户任务、停 runtime、回到未初始化。
  const callsBeforeDestroy = runtime.calls.length
  const destroyed = await callOk(host, 'POST', '/lifecycle/destroy', { confirm: '销毁' })
  assert.equal(destroyed.home, newHome)
  assert.equal(destroyed.removed, true)
  assert.deepEqual(destroyed.warnings, []) // 默认保留长期记忆：只销毁 TA 家
  assert.equal(destroyed.reme.action, 'kept')
  assert.equal(existsSync(newHome), false)
  assert.equal(existsSync(home), true, '销毁当前家不能删除旧家')
  assert.equal(readHomeFile(home, 'SOUL.md'), nextSoul)

  const destroyCalls = runtime.calls.slice(callsBeforeDestroy)
  assert.ok(destroyCalls.some(item => item.op === 'stop' && item.home === newHome))
  assert.equal(runtime.running, false)
  assert.equal(schedule.items.some(item => item.id === USER_TASK.id), true)
  assert.equal(schedule.items.some(item => item.id === otherReview.id), true)
  assert.deepEqual(
    reviewTasks(schedule).map(item => item.target.create.cwd),
    [join(root, 'other-home')],
    '只应保留其他家的回顾任务',
  )
  assert.equal(host.lifecycle.operation, null)

  const uninitialized = await callOk(host, 'GET', '/status')
  assert.equal(uninitialized.initialized, false)
  assert.equal(uninitialized.lifecycle, 'uninitialized')
  assert.equal(uninitialized.existing, false)
  assert.equal(uninitialized.home, newHome) // config 仍指向已删除的家，状态派生为未初始化
  assert.equal(uninitialized.persona.soul, false)

  // 6. 没有任何代码创建 ~/.dsh（HOME 已被隔离到临时沙箱）。
  assert.equal(existsSync(join(SANDBOX_HOME, '.dsh')), false, '测试期间不得写入 ~/.dsh')
  assert.equal(existsSync(world.raw.imConnectDir), false, '只读检测不应创建 im-connect 目录')
})

// ---------------------------------------------------------------------------
// 已有 TA 的升级路径
// ---------------------------------------------------------------------------

test('已有 TA 家：初始化只补标记和缺失目录，不覆盖 SOUL/USER，也不写配置', async t => {
  const world = createWorld(t)
  const { host, runtime, editor, root } = world
  const home = join(root, 'existing-home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'SOUL.md'), '我自己写的灵魂\n')
  writeFileSync(join(home, 'USER.md'), '我自己写的档案\n')
  world.raw.taHome = home // 模拟 0.2.0 老用户：配置已经指向这个家

  const result = await callOk(host, 'POST', '/home/init', { path: home })
  assert.equal(result.initialized, true)
  assert.equal(result.configChanged, false)
  assert.equal(result.marked, true)
  assert.equal(editor.calls.length, 0, '同一个家不需要重写配置')
  assert.equal(readHomeFile(home, 'SOUL.md'), '我自己写的灵魂\n')
  assert.equal(readHomeFile(home, 'USER.md'), '我自己写的档案\n')
  assert.equal(existsSync(join(home, HOME_MARKER)), true)
  for (const dir of ['diary', 'notes', '认识', 'outings', 'inbox', 'state']) {
    assert.equal(existsSync(join(home, dir)), true, `老用户升级应补齐目录 ${dir}`)
  }
  assert.deepEqual(runtime.calls, [{ op: 'start', home }], 'runtime 未运行时应直接 start')

  const status = await callOk(host, 'GET', '/status')
  assert.equal(status.initialized, true)
  assert.equal(status.homeMarked, true)
  assert.equal(status.home, home)
})

// ---------------------------------------------------------------------------
// 生命周期串行与错误恢复
// ---------------------------------------------------------------------------

test('生命周期写操作串行：两次转生按调用顺序执行，不交叉', async t => {
  const world = createWorld(t)
  const { host, config, runtime, root } = world
  const homeA = join(root, 'home-a')
  const homeB = join(root, 'home-b')
  const homeC = join(root, 'home-c')

  await callOk(host, 'POST', '/home/init', { path: homeA })
  const callsAfterInit = runtime.calls.length

  const first = await call(host, 'POST', '/lifecycle/reincarnate', { newHome: homeB, confirm: '转生' })
  const second = await call(host, 'POST', '/lifecycle/reincarnate', { newHome: homeC, confirm: '转生' })
  assert.equal(first.status, 200)
  assert.equal(first.payload.ok, true)
  assert.equal(second.status, 200)
  assert.equal(second.payload.ok, true)
  assert.equal(config.taHome, homeC)
  assert.equal(existsSync(homeB), true)
  assert.equal(existsSync(homeC), true)

  // 第一次转生的 stop/start 全部结束后，第二次转生才开始 stop。
  assert.deepEqual(runtime.calls.slice(callsAfterInit), [
    { op: 'stop', home: homeA },
    { op: 'rebind', home: homeB },
    { op: 'stop', home: homeB },
    { op: 'start', home: homeB },
    { op: 'stop', home: homeB },
    { op: 'rebind', home: homeC },
    { op: 'stop', home: homeC },
    { op: 'start', home: homeC },
  ])

  const status = await callOk(host, 'GET', '/status')
  assert.equal(status.home, homeC)
  assert.equal(status.initialized, true)
  const reviews = reviewTasks(world.schedule)
  assert.equal(reviews.length, 1, '连续转生后只保留当前家的回顾任务')
  assert.equal(reviews[0].target.create.cwd, homeC)
})

test('configEditor 抛错时转生失败并恢复旧 runtime，队列仍可继续销毁', async t => {
  const world = createWorld(t)
  const { host, config, runtime, editor, root } = world
  const home = join(root, 'home')
  const failedHome = join(root, 'home-failed')

  await callOk(host, 'POST', '/home/init', { path: home })
  const callsAfterInit = runtime.calls.length
  editor.fail = true

  await expectSettingsError(call(host, 'POST', '/lifecycle/reincarnate', {
    newHome: failedHome,
    confirm: '转生',
  }), 500, 'REINCARNATE_FAILED')

  assert.equal(config.taHome, home, '配置写失败时 taHome 必须保持旧家')
  assert.equal(runtime.running, true)
  assert.deepEqual(runtime.calls.slice(callsAfterInit), [
    { op: 'stop', home },
    { op: 'start', home },
  ])
  assert.equal(host.lifecycle.operation, null, '失败后不能卡在 reincarnating')
  assert.equal(existsSync(home), true)
  // 本次新建的空家在配置切换前失败时会被清理，避免留下半成品。
  assert.equal(existsSync(failedHome), false)

  // 队列没有被失败污染：随后的销毁可以正常执行。
  const destroyed = await callOk(host, 'POST', '/lifecycle/destroy', { confirm: '销毁' })
  assert.equal(destroyed.removed, true)
  assert.equal(existsSync(home), false)
  const status = await callOk(host, 'GET', '/status')
  assert.equal(status.initialized, false)
  assert.equal(status.lifecycle, 'uninitialized')
})

test('生命周期进行中新的写请求返回 409 LIFECYCLE_BUSY', async t => {
  const world = createWorld(t)
  const { host, config, root } = world
  const home = join(root, 'home')
  await callOk(host, 'POST', '/home/init', { path: home })
  host.lifecycle.operation = 'reincarnating'
  await expectSettingsError(call(host, 'PUT', '/persona', {
    soul: 'a', user: 'b', soulRevision: 'r1', userRevision: 'r2',
  }), 409, 'LIFECYCLE_BUSY')
  await expectSettingsError(
    call(host, 'POST', '/lifecycle/destroy', { confirm: '销毁' }),
    409,
    'LIFECYCLE_BUSY',
  )
  host.lifecycle.operation = null
  assert.equal(existsSync(home), true)
})

test('销毁时可以选择清空长期记忆', async t => {
  const world = createWorld(t)
  const { host, raw, root, runtime } = world
  const home = join(root, 'home')
  await callOk(host, 'POST', '/home/init', { path: home })
  raw.remeDataDir = join(root, 'memory')
  const resetCalls = []
  host.resetReme = async options => {
    resetCalls.push(options)
    return { skipped: false, reset: true, health: 'healthy', warnings: [] }
  }

  const destroyed = await callOk(host, 'POST', '/lifecycle/destroy', {
    confirm: '销毁',
    removeRemeMemory: true,
    memoryConfirm: '清空记忆',
  })
  assert.equal(destroyed.removed, true)
  assert.equal(destroyed.reme.action, 'cleared')
  assert.equal(resetCalls.length, 1)
  assert.equal(resetCalls[0].taHome, home)
  assert.equal(existsSync(home), false)
  assert.ok(runtime.calls.some(item => item.op === 'stop' && item.home === home))
})

test('销毁要清空记忆但未配置目录时返回 400 且不删家', async t => {
  const world = createWorld(t)
  const { host, root } = world
  const home = join(root, 'home')
  await callOk(host, 'POST', '/home/init', { path: home })
  await expectSettingsError(call(host, 'POST', '/lifecycle/destroy', {
    confirm: '销毁',
    removeRemeMemory: true,
    memoryConfirm: '清空记忆',
  }), 400, 'REME_DIR_NOT_CONFIGURED')
  assert.equal(existsSync(home), true)
})

// ---------------------------------------------------------------------------
// 失败路径
// ---------------------------------------------------------------------------

test('确认文字错误返回 400，且不改变家、runtime、回顾任务', async t => {
  const world = createWorld(t)
  const { host, config, runtime, schedule, root } = world
  const home = join(root, 'home')
  await callOk(host, 'POST', '/home/init', { path: home })

  const callsAfterInit = runtime.calls.length
  const idsAfterInit = schedule.items.map(item => item.id).sort()

  await expectSettingsError(call(host, 'POST', '/lifecycle/reincarnate', {
    newHome: join(root, 'home-2'),
    confirm: '转生吧',
  }), 400, 'CONFIRM_REQUIRED')
  await expectSettingsError(call(host, 'POST', '/lifecycle/destroy', {
    confirm: '删掉',
  }), 400, 'CONFIRM_REQUIRED')

  assert.equal(config.taHome, home)
  assert.equal(existsSync(home), true)
  assert.equal(runtime.calls.length, callsAfterInit)
  assert.deepEqual(schedule.items.map(item => item.id).sort(), idsAfterInit)
})

test('未初始化时转生返回 400 NOT_INITIALIZED，且不创建新家、不动 runtime', async t => {
  const world = createWorld(t)
  const { host, config, runtime, root } = world
  const target = join(root, 'home-2')

  await expectSettingsError(call(host, 'POST', '/lifecycle/reincarnate', {
    newHome: target,
    confirm: '转生',
  }), 400, 'NOT_INITIALIZED')

  assert.equal(existsSync(target), false)
  assert.deepEqual(runtime.calls, [])
  assert.equal(config.taHome, join(root, 'configured-home'))
})

test('家本身注册为工作区时仍可销毁', async t => {
  const world = createWorld(t)
  const { host, state, root } = world
  const home = join(root, 'home')
  await callOk(host, 'POST', '/home/init', { path: home })

  // “去找 TA”会把家本身注册为工作区；这不能阻止有标记家的销毁。
  state.workspacePaths.push(home)
  const result = await callOk(host, 'POST', '/lifecycle/destroy', { confirm: '销毁' })
  assert.equal(result.removed, true)
  assert.equal(existsSync(home), false)
  state.workspacePaths.length = 0
})

test('销毁拒绝包含工作区根的目录和无标记目录，且不动 runtime', async t => {
  const world = createWorld(t)
  const { host, runtime, state, root } = world
  const home = join(root, 'home')
  await callOk(host, 'POST', '/home/init', { path: home })
  const callsAfterInit = runtime.calls.length

  // 家内部包含另一个工作区根 → 删除家会连带删掉工作区，拒绝。
  const nested = join(home, 'nested-workspace')
  mkdirSync(nested, { recursive: true })
  state.workspacePaths.push(nested)
  await expectSettingsError(call(host, 'POST', '/lifecycle/destroy', {
    confirm: '销毁',
  }), 400, 'HOME_CONTAINS_PROTECTED')
  assert.equal(existsSync(home), true)
  assert.equal(runtime.calls.length, callsAfterInit)
  state.workspacePaths.length = 0

  // 有人设文件但没有 .ta-home 标记 → HOME_NOT_MARKED。
  const unmarked = join(root, 'unmarked-home')
  mkdirSync(unmarked, { recursive: true })
  writeFileSync(join(unmarked, 'SOUL.md'), '别人写的灵魂\n')
  writeFileSync(join(unmarked, 'USER.md'), '别人写的档案\n')
  world.raw.taHome = unmarked
  await expectSettingsError(call(host, 'POST', '/lifecycle/destroy', {
    confirm: '销毁',
  }), 400, 'HOME_NOT_MARKED')
  assert.equal(readHomeFile(unmarked, 'SOUL.md'), '别人写的灵魂\n')
  assert.equal(readHomeFile(unmarked, 'USER.md'), '别人写的档案\n')
})

// ---------------------------------------------------------------------------
// 零散契约：dispatch 是对外 HTTP 适配层的唯一入口
// ---------------------------------------------------------------------------

test('dispatch 成功响应统一为 { status: 200, payload: { ok: true, data } }', async t => {
  const world = createWorld(t)
  const result = await call(world.host, 'GET', '/status')
  assert.equal(result.status, 200)
  assert.equal(result.payload.ok, true)
  assert.equal(typeof result.payload.data, 'object')
  assert.equal(typeof result.payload.data.initialized, 'boolean')
})

test('未知路径返回 404，方法不允许返回 405 并带 Allow', async t => {
  const world = createWorld(t)
  await assert.rejects(
    call(world.host, 'GET', '/nope'),
    error => error.status === 404 && error.code === 'NOT_FOUND',
  )
  await assert.rejects(
    call(world.host, 'PUT', '/status', {}),
    error => error.status === 405 && error.code === 'METHOD_NOT_ALLOWED',
  )
})
