import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMaintenanceTools } from '../src/host/tools/index.js'

test('maintenance tool waits for the deterministic engine and reports status', async () => {
  const calls = []
  const runtime = {
    runMaintenanceNow(options) {
      calls.push(options)
      return { started: true, runId: 'run-1' }
    },
    async whenIdle() {
      return { runId: 'run-1', status: 'ok', success: true, stages: [{ stage: 'diary', status: 'ok' }] }
    },
  }
  const [tool] = buildMaintenanceTools(runtime)
  assert.equal(tool.name, 'ta_maintenance_run')
  const value = await tool.execute({}, { agent: { session: { id: 'session-trigger' } } })
  const result = JSON.parse(value)
  assert.equal(result.runId, 'run-1')
  assert.equal(result.success, true)
  assert.deepEqual(calls, [{ reason: 'schedule', triggerSessionId: 'session-trigger' }])
})

test('maintenance tool refuses when the engine is already running', async () => {
  const [tool] = buildMaintenanceTools({
    runMaintenanceNow: () => ({ started: false, reason: 'running' }),
    whenIdle: async () => null,
  })
  const value = await tool.execute({}, { agent: { session: { id: 'session-busy' } } })
  assert.match(value, /回顾未启动/)
})
