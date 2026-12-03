import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ensureReviewSchedule, reconcileReviewSchedule, removeReviewSchedule,
} from '../settings/schedule.js'
import { REVIEW_TITLE } from '../prompts.js'

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-schedule-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeSchedule(entries = []) {
  const items = entries.map(entry => ({ ...entry }))
  let nextId = 1
  return {
    items,
    created: [],
    deleteResults: undefined,
    async catalog() {
      return items.map(item => ({ ...item }))
    },
    async list() {
      return { items: items.map(item => ({ ...item })), total: items.length }
    },
    async create(input) {
      if (this.createError) throw this.createError
      const entry = { id: `task-${nextId++}`, status: 'active', ...input }
      items.push(entry)
      this.created.push(entry)
      return entry
    },
    async edit(request) {
      if (this.deleteResults) return this.deleteResults(request)
      if (request?.action !== 'delete') throw new Error(`不支持的操作：${request?.action}`)
      const index = items.findIndex(item => item.id === request.id)
      if (index < 0) return { id: request.id, deleted: false, code: 'schedule_not_found' }
      items.splice(index, 1)
      return { id: request.id, deleted: true }
    },
  }
}

function ctxWith(schedule) {
  return {
    get(name) {
      return name === 'schedule' ? schedule : undefined
    },
  }
}

function reviewTask(id, cwd) {
  return {
    id,
    title: REVIEW_TITLE,
    status: 'active',
    target: { kind: 'new_once', create: cwd === undefined ? {} : { cwd } },
  }
}

function userTask(id, title, cwd) {
  return {
    id,
    title,
    status: 'active',
    target: { kind: 'new_once', create: cwd === undefined ? {} : { cwd } },
  }
}

test('removeReviewSchedule 只删除 cwd 匹配当前家的回顾任务', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  const other = join(dir, 'other')
  mkdirSync(home, { recursive: true })
  mkdirSync(other, { recursive: true })
  const schedule = makeSchedule([
    reviewTask('home-review', home),
    reviewTask('other-review', other),
    userTask('user-task', '喝水', home),
  ])

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 1)
  assert.equal(result.skipped, 0)
  assert.deepEqual(result.warnings, [])
  assert.deepEqual(schedule.items.map(item => item.id).sort(), ['other-review', 'user-task'])
})

test('removeReviewSchedule 用 realpath 比较目录（符号链接也算同一个家）', async t => {
  const dir = tempDir(t)
  const real = join(dir, 'real')
  mkdirSync(real, { recursive: true })
  const link = join(dir, 'link')
  symlinkSync(real, link)
  const schedule = makeSchedule([reviewTask('home-review', real)])

  const result = await removeReviewSchedule(ctxWith(schedule), link, undefined)

  assert.equal(result.removed, 1)
  assert.equal(schedule.items.length, 0)
})

test('removeReviewSchedule 无 cwd 且同名任务唯一时保守删除并 warning', async t => {
  const home = join(tmpdir(), 'dsh-ta-schedule-not-created')
  const schedule = makeSchedule([reviewTask('legacy-review', undefined)])

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 1)
  assert.equal(schedule.items.length, 0)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /保守匹配/)
})

test('removeReviewSchedule 多个同名无 cwd 任务时全部跳过并 warning', async t => {
  const home = join(tmpdir(), 'dsh-ta-schedule-not-created')
  const schedule = makeSchedule([
    reviewTask('legacy-1', undefined),
    reviewTask('legacy-2', undefined),
    userTask('user-task', '喝水', home),
  ])

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 0)
  assert.deepEqual(schedule.items.map(item => item.id).sort(), ['legacy-1', 'legacy-2', 'user-task'])
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /缺少目标目录/)
})

test('removeReviewSchedule 有多个同名任务时不会把无 cwd 的当成当前家', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  const other = join(dir, 'other')
  mkdirSync(home, { recursive: true })
  mkdirSync(other, { recursive: true })
  const schedule = makeSchedule([
    reviewTask('legacy', undefined),
    reviewTask('other-review', other),
  ])

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 0)
  assert.equal(schedule.items.length, 2)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /缺少目标目录/)
})

test('removeReviewSchedule 不碰指向已有 Session 的同名任务', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const schedule = makeSchedule([{
    id: 'session-review',
    title: REVIEW_TITLE,
    status: 'active',
    target: { kind: 'session', sessionId: 'session-42' },
  }])

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 0)
  assert.equal(schedule.items.length, 1)
  assert.deepEqual(result.warnings, [])
})

test('removeReviewSchedule 同名任务不止一个时不按标题误删无 target 的任务', async t => {
  const home = join(tmpdir(), 'dsh-ta-schedule-not-created')
  const schedule = makeSchedule([
    { id: 'legacy', title: REVIEW_TITLE, status: 'active' },
    {
      id: 'session-review',
      title: REVIEW_TITLE,
      status: 'active',
      target: { kind: 'session', sessionId: 'session-42' },
    },
  ])

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 0)
  assert.equal(schedule.items.length, 2)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /缺少目标目录/)
})

test('removeReviewSchedule 删除被拒时记为 skipped 并 warning', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const schedule = makeSchedule([reviewTask('home-review', home)])
  schedule.deleteResults = request => ({
    id: request.id,
    deleted: false,
    code: 'schedule_not_found',
  })

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 0)
  assert.equal(result.skipped, 1)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /未删除/)
  assert.equal(schedule.items.length, 1)
})

test('removeReviewSchedule 日程服务不可用时 warning 且不抛错', async () => {
  const result = await removeReviewSchedule({ get: () => undefined }, '/tmp/whatever', undefined)
  assert.equal(result.removed, 0)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /日程服务不可用/)
})

test('removeReviewSchedule 支持只有 list() 的日程服务', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  mkdirSync(home, { recursive: true })
  const items = [reviewTask('home-review', home)]
  const schedule = {
    items,
    async list() {
      return { items: items.map(item => ({ ...item })) }
    },
    async edit(request) {
      const index = items.findIndex(item => item.id === request.id)
      items.splice(index, 1)
      return { id: request.id, deleted: true }
    },
  }

  const result = await removeReviewSchedule(ctxWith(schedule), home, undefined)

  assert.equal(result.removed, 1)
  assert.equal(items.length, 0)
})

test('ensureReviewSchedule 为当前家创建一个每日回顾任务', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  const schedule = makeSchedule()

  const result = await ensureReviewSchedule(ctxWith(schedule), {
    taHome: home,
    timezone: 'Asia/Shanghai',
  })

  assert.equal(result.created, true)
  assert.equal(result.existing, false)
  assert.deepEqual(result.warnings, [])
  assert.equal(schedule.created.length, 1)
  const created = schedule.created[0]
  assert.equal(created.title, REVIEW_TITLE)
  assert.equal(created.target.kind, 'new_once')
  assert.equal(created.target.create.cwd, home)
  assert.equal(created.target.create.agentPreset, 'ta-review')
  assert.equal(created.timing.kind, 'rrule')
  assert.match(created.timing.rrule, /^DTSTART;TZID=Asia\/Shanghai:\d{8}T230000\nRRULE:FREQ=DAILY$/)
})

test('ensureReviewSchedule 已有当前家的回顾任务时不重复创建', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  const schedule = makeSchedule([reviewTask('home-review', home)])

  const result = await ensureReviewSchedule(ctxWith(schedule), {
    taHome: home,
    timezone: 'Asia/Shanghai',
  })

  assert.equal(result.created, false)
  assert.equal(result.existing, true)
  assert.equal(schedule.created.length, 0)
})

test('ensureReviewSchedule 只存在别的家的回顾任务时会再建一个', async t => {
  const dir = tempDir(t)
  const home = join(dir, 'home')
  const other = join(dir, 'other')
  const schedule = makeSchedule([reviewTask('other-review', other)])

  const result = await ensureReviewSchedule(ctxWith(schedule), {
    taHome: home,
    timezone: 'Asia/Shanghai',
  })

  assert.equal(result.created, true)
  assert.equal(schedule.items.length, 2)
  assert.equal(schedule.items.filter(item => item.title === REVIEW_TITLE).length, 2)
})

test('ensureReviewSchedule 创建失败时返回 warning 不抛错', async t => {
  const dir = tempDir(t)
  const schedule = makeSchedule()
  schedule.createError = new Error('日程存储满了')

  const result = await ensureReviewSchedule(ctxWith(schedule), {
    taHome: join(dir, 'home'),
    timezone: 'Asia/Shanghai',
  })

  assert.equal(result.created, false)
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /创建回顾任务失败/)
})

test('reconcileReviewSchedule 清理旧家、保留其它任务并为新家创建任务', async t => {
  const dir = tempDir(t)
  const oldHome = join(dir, 'old-home')
  const newHome = join(dir, 'new-home')
  const other = join(dir, 'other')
  mkdirSync(oldHome, { recursive: true })
  mkdirSync(newHome, { recursive: true })
  mkdirSync(other, { recursive: true })
  const schedule = makeSchedule([
    reviewTask('old-review', oldHome),
    reviewTask('other-review', other),
    userTask('user-task', '喝水', oldHome),
  ])

  const result = await reconcileReviewSchedule(
    ctxWith(schedule),
    { taHome: newHome, timezone: 'Asia/Shanghai' },
    oldHome,
    undefined,
  )

  assert.equal(result.created, true)
  assert.deepEqual(result.warnings, [])
  const ids = schedule.items.map(item => item.id).sort()
  assert.deepEqual(ids, ['other-review', 'task-1', 'user-task'])
  const created = schedule.items.find(item => item.id === 'task-1')
  assert.equal(created.target.create.cwd, newHome)
})
