import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { runJurisdictionTick } from '../src/host/runtime.js'
import { readOutingActive, readOutingState } from '../src/host/outing/index.js'

function makeWorld({ onCreate } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-jurisdiction-'))
  const home = join(root, 'home')
  ensureHome(home)
  const config = normalizeConfig({
    taHome: home,
    timezone: 'Asia/Shanghai',
    jurisdictions: [home],
    jurisdictionOutingEnabled: true,
    outingBudgetPerDayCny: 1,
    outingBudgetPerTripCny: 0.3,
  })
  const sessions = []
  const ctx = {
    logger: { warn() {}, info() {} },
    get(name) {
      if (name !== 'sessionController') return undefined
      return {
        async create(input) {
          if (onCreate) return onCreate(input)
          const sessionId = `jurisdiction-${sessions.length + 1}`
          sessions.push({ id: sessionId, followup: null })
          return { sessionId }
        },
        async resolveAgent(sessionId) {
          const session = sessions.find(item => item.id === sessionId)
          if (!session) return null
          return {
            agent: {
              async followup(message) {
                session.followup = message
                if (session.failFollowup) throw new Error('followup failed')
              },
            },
          }
        },
      }
    },
  }
  return {
    root, home, config, ctx, sessions,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test('辖区 tick 由 Host 预留并绑定会话，同一天只 dispatch 一次', async () => {
  const world = makeWorld()
  try {
    const first = await runJurisdictionTick(world.ctx, world.config, { nowMs: Date.now() })
    assert.equal(first.started, true)
    assert.equal(world.sessions.length, 1)
    const active = readOutingActive(world.config)
    assert.equal(active.source, 'jurisdiction')
    assert.equal(active.phase, 'dispatched')
    assert.equal(active.sessionId, world.sessions[0].id)
    assert.equal(readOutingState(world.config).count, 1)
    const scene = world.sessions[0].followup.content[0].text
    assert.doesNotMatch(scene, /ta_outing_start/)
    assert.match(scene, /ta_outing_finish/)

    const marker = JSON.parse(readFileSync(join(world.home, 'state/jurisdiction-outing.json'), 'utf8'))
    assert.equal(marker.status, 'dispatched')
    const second = await runJurisdictionTick(world.ctx, world.config, { nowMs: Date.now() })
    assert.equal(second.started, false)
    assert.equal(second.reason, 'already-dispatched')
    assert.equal(world.sessions.length, 1)
  } finally {
    world.cleanup()
  }
})

test('辖区创建失败释放占位，下次用同一 runId 重试', async () => {
  let fail = true
  const world = makeWorld({
    onCreate() {
      if (fail) throw new Error('create failed')
      const sessionId = 'jurisdiction-retry'
      worldRef.sessions.push({ id: sessionId, followup: null })
      return { sessionId }
    },
  })
  const worldRef = world
  try {
    const first = await runJurisdictionTick(world.ctx, world.config, { nowMs: Date.now() })
    assert.equal(first.started, false)
    assert.equal(readOutingActive(world.config), null)
    assert.equal(readOutingState(world.config).count, 0)
    const failed = JSON.parse(readFileSync(join(world.home, 'state/jurisdiction-outing.json'), 'utf8'))
    assert.equal(failed.status, 'failed')
    const runId = failed.runId

    fail = false
    const second = await runJurisdictionTick(world.ctx, world.config, { nowMs: Date.now() })
    assert.equal(second.started, true)
    assert.equal(second.runId, runId)
    assert.equal(world.sessions.length, 1)
  } finally {
    world.cleanup()
  }
})
