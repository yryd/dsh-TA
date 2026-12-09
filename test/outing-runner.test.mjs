import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import {
  ensurePlan, finishOuting, readOutingActive, readPlan, readOutingState, setTodayKeyword, startOuting, writeOutingState,
} from '../src/host/outing/index.js'
import { runOutingNow, runScheduledOuting } from '../src/host/outing/runner.js'
import { readTaskProfile, writeTaskProfile } from '../src/host/tasks/profiles.js'

function makeWorld(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-runner-'))
  const home = join(root, 'home')
  ensureHome(home)
  const config = normalizeConfig({
    taHome: home,
    timezone: 'Asia/Shanghai',
    outingRandomSource: 'corpus',
    ...extra,
  })
  const sessions = []
  const ctx = {
    logger: { warn() {}, info() {} },
    on() { return () => {} },
    get(name) {
      if (name !== 'sessionController') return undefined
      return {
        async create() {
          const sessionId = `outing-session-${sessions.length + 1}`
          sessions.push({ id: sessionId })
          return { sessionId }
        },
        async resolveAgent(sessionId) {
          const entry = sessions.find(item => item.id === sessionId) ?? { id: sessionId }
          return {
            agent: {
              session: { id: sessionId },
              async followup(message) { entry.followup = message },
              cancel() { entry.cancelled = true },
            },
          }
        },
      }
    },
  }
  return { root, home, config, ctx, sessions, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('自动出门：随机探索生成候选、创建 outing 会话并标记 running', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const plan = ensurePlan(world.config, { random: () => 0 })
  const result = await runScheduledOuting(world.ctx, world.config, {
    plan,
    now: () => Date.now(),
    random: () => 0.99,
    logger: world.ctx.logger,
  })
  assert.equal(result.started, true)
  assert.equal(world.sessions.length, 1)
  const followed = world.sessions[0].followup
  assert.ok(followed)
  const scene = followed.content[0].text
  assert.match(scene, /模式：探索/)
  assert.match(scene, /随机种子候选/)
  assert.doesNotMatch(scene, /ta_outing_start/)
  assert.match(scene, /ta_outing_finish/)
  const active = readOutingActive(world.config)
  assert.equal(active.phase, 'dispatched')
  assert.equal(active.sessionId, world.sessions[0].id)
  const running = readPlan(world.config)
  assert.equal(running.status, 'running')
  assert.equal(running.mode, 'explore')
  assert.equal(running.source, 'random')
  assert.ok(running.budgetLimitCny > 0)
  const internal = JSON.parse(readFileSync(join(world.home, 'state/internal-sessions.json'), 'utf8'))
  assert.equal(internal[world.sessions[0].id], 'outing')
})

test('自动出门：今日额度为 0 时跳过并记计划 skipped', async t => {
  const world = makeWorld({ outingBudgetPerDayCny: 0 })
  t.after(() => world.cleanup())
  const plan = ensurePlan(world.config)
  const result = await runScheduledOuting(world.ctx, world.config, { plan, logger: world.ctx.logger })
  assert.equal(result.started, false)
  assert.equal(result.reason, 'budget')
  assert.equal(readPlan(world.config).status, 'skipped')
  assert.equal(world.sessions.length, 0)
})

test('外出任务素材方案控制自动深入带入的历史条数', async t => {
  const world = makeWorld({ outingDeepenWeight: 100 })
  t.after(() => world.cleanup())
  startOuting(world.config, { keyword: '较早的记录', mode: 'explore', source: 'given' })
  finishOuting(world.config, { seen: '旧内容', judgment: '旧判断' })
  startOuting(world.config, { keyword: '最近的记录', mode: 'explore', source: 'given' })
  finishOuting(world.config, { seen: '新内容', judgment: '新判断' })

  const before = readTaskProfile(world.config, 'outing')
  writeTaskProfile(world.config, 'outing', { historyCount: 1 }, { revision: before.revision })
  const plan = ensurePlan(world.config, { random: () => 0 })
  const result = await runScheduledOuting(world.ctx, world.config, {
    plan,
    now: () => Date.now(),
    random: () => 0,
    logger: world.ctx.logger,
  })
  assert.equal(result.started, true)
  const scene = world.sessions[0].followup.content[0].text
  assert.match(scene, /模式：深入/)
  assert.match(scene, /最近的记录/)
  assert.doesNotMatch(scene, /较早的记录/)
})

test('现在出门不改变当天计划，关键词直接进 scene', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const plan = setTodayKeyword(world.config, '城市菜市场')
  const result = await runOutingNow(world.ctx, world.config, { keyword: '城市菜市场', logger: world.ctx.logger })
  assert.equal(result.started, true)
  const scene = world.sessions[0].followup.content[0].text
  assert.match(scene, /本次主题：城市菜市场/)
  const after = readPlan(world.config)
  assert.equal(after.status, plan.status)
  // 宿主接管 start 后，一次性主题在成功接管时消费一次；计划状态不变。
  assert.equal(after.keyword, null)
})

test('现在出门遇到陈旧 active 先清掉再继续', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const { trip } = startOuting(world.config, { keyword: '旧方向', mode: 'explore', source: 'given' })
  const state = readOutingState(world.config)
  writeOutingState(world.config, {
    ...state,
    active: { ...trip, startedAt: new Date(Date.now() - 21 * 60 * 1000).toISOString() },
  })
  const result = await runOutingNow(world.ctx, world.config, { keyword: '新方向', logger: world.ctx.logger })
  assert.equal(result.started, true)
  assert.equal(readOutingActive(world.config).keyword, '新方向')
  assert.equal(readOutingActive(world.config).sessionId, 'outing-session-1')
  const scene = world.sessions[0].followup.content[0].text
  assert.match(scene, /本次主题：新方向/)
})

test('并发的现在出门只创建一次会话，另一个返回 OUTING_BUSY', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const results = await Promise.allSettled([
    runOutingNow(world.ctx, world.config, { keyword: '甲', logger: world.ctx.logger }),
    runOutingNow(world.ctx, world.config, { keyword: '乙', logger: world.ctx.logger }),
  ])
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1)
  const rejected = results.find(item => item.status === 'rejected')
  assert.equal(rejected.reason.code, 'OUTING_BUSY')
  assert.equal(world.sessions.length, 1)
})

test('创建会话失败释放 Host 占位与当天次数', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const original = world.ctx.get
  world.ctx.get = name => {
    if (name !== 'sessionController') return original(name)
    return {
      async create() { throw new Error('create failed') },
      async resolveAgent() { return null },
    }
  }
  await assert.rejects(
    () => runOutingNow(world.ctx, world.config, { keyword: '失败主题', logger: world.ctx.logger }),
    /create failed/,
  )
  assert.equal(readOutingActive(world.config), null)
  assert.equal(readOutingState(world.config).count, 0)
  assert.equal(world.sessions.length, 0)
})
