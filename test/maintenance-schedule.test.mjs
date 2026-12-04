import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAINTENANCE_PROMPT, MAINTENANCE_TASK_TITLE, ensureMaintenanceSchedule, removeMaintenanceSchedule,
} from '../src/host/maintenance/schedule.js'

function fakeSchedule() {
  const tasks = new Map()
  let sequence = 0
  return {
    tasks,
    async catalog() { return [...tasks.values()] },
    async create(request) {
      const entry = { id: `s-${++sequence}`, status: 'active', ...request }
      tasks.set(entry.id, entry)
      return entry
    },
    async edit(request) {
      const entry = tasks.get(request.id)
      if (request.action === 'delete') { tasks.delete(request.id); return { deleted: true } }
      Object.assign(entry, request.patch)
      return entry
    },
  }
}

const config = { taHome: '/tmp/ta-home', timezone: 'Asia/Shanghai', maintenanceTime: '23:00', maintenanceEnabled: true }

test('ensure creates one official new-session maintenance task', async () => {
  const schedule = fakeSchedule()
  const ctx = { get: name => name === 'schedule' ? schedule : undefined }
  const first = await ensureMaintenanceSchedule(ctx, config)
  assert.equal(first.active, true)
  assert.equal(schedule.tasks.size, 1)
  const task = [...schedule.tasks.values()][0]
  assert.equal(task.title, MAINTENANCE_TASK_TITLE)
  assert.equal(task.prompt, MAINTENANCE_PROMPT)
  assert.deepEqual(task.target, { kind: 'new', create: { cwd: '/tmp/ta-home', agentPreset: 'ta-maintenance' } })
  assert.deepEqual(task.timing, { kind: 'daily', daily: { time: '23:00:00', time_zone: 'Asia/Shanghai' } })
  const second = await ensureMaintenanceSchedule(ctx, config)
  assert.equal(second.updated, true)
  assert.equal(schedule.tasks.size, 1)
})

test('disabled removes the maintenance task and stale review task', async () => {
  const schedule = fakeSchedule()
  await schedule.create({ title: 'Ta 夜间回顾', prompt: 'old', timing: {}, target: {} })
  const ctx = { get: name => name === 'schedule' ? schedule : undefined }
  const result = await ensureMaintenanceSchedule(ctx, { ...config, maintenanceEnabled: false })
  assert.equal(result.active, false)
  assert.equal(schedule.tasks.size, 0)
})

test('remove only deletes the maintenance task', async () => {
  const schedule = fakeSchedule()
  await schedule.create({ title: 'other', prompt: 'keep', timing: {}, target: {} })
  await schedule.create({ title: MAINTENANCE_TASK_TITLE, prompt: 'remove', timing: {}, target: {} })
  const ctx = { get: name => name === 'schedule' ? schedule : undefined }
  const result = await removeMaintenanceSchedule(ctx)
  assert.equal(result.removed, 1)
  assert.deepEqual([...schedule.tasks.values()].map(task => task.title), ['other'])
})
