import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { dispatch } from '../src/host/settings/routes.js'

function makeWorld({ createHome = true, extra = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-routes-'))
  const home = join(root, 'home')
  if (createHome) ensureHome(home)
  const config = normalizeConfig({
    taHome: home,
    timezone: 'Asia/Shanghai',
    outingRandomSource: 'corpus',
    ...extra,
  })
  const created = []
  const ctx = {
    get(name) {
      if (name === 'sessionController') {
        return {
          async create() {
            const sessionId = `outing-session-${created.length + 1}`
            created.push(sessionId)
            return { sessionId }
          },
          async resolveAgent(sessionId) {
            return {
              agent: {
                session: { id: sessionId },
                async followup(message) { this.lastMessage = message },
              },
            }
          },
        }
      }
      return undefined
    },
  }
  const host = {
    ctx,
    config,
    logger: { warn() {}, info() {} },
    lifecycle: { operation: null },
    queue: fn => Promise.resolve().then(fn),
  }
  return { root, home, config, host, ctx, created, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

async function call(host, method, path, body) {
  try {
    const result = await dispatch(host, { method, path, body })
    return { status: result.status, data: result.payload.data }
  } catch (error) {
    return { status: error.status ?? 500, code: error.code, message: error.message }
  }
}

test('GET /outing 未初始化家返回 initialized=false', async t => {
  const world = makeWorld({ createHome: false })
  t.after(() => world.cleanup())
  const result = await call(world.host, 'GET', '/outing')
  assert.equal(result.status, 200)
  assert.equal(result.data.initialized, false, JSON.stringify(result.data))
  assert.deepEqual(result.data.history, [])
  const blocked = await call(world.host, 'PUT', '/outing/today', { keyword: '城市' })
  assert.equal(blocked.status, 400)
  assert.equal(blocked.code, 'OUTING_HOME_UNINITIALIZED')
})

test('今日关键词、隐藏候选、清空与历史接口', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const keyword = await call(world.host, 'PUT', '/outing/today', { keyword: '城市菜市场' })
  assert.equal(keyword.status, 200, JSON.stringify(keyword))
  assert.equal(keyword.data.keyword, '城市菜市场')
  const next = await call(world.host, 'PUT', '/outing/next', { keyword: '下一次' })
  assert.equal(next.status, 200)
  assert.equal(next.data.keyword, '下一次')

  const random = await call(world.host, 'POST', '/outing/random')
  assert.equal(random.status, 200)
  assert.equal(random.data.hasHiddenSeeds, true)
  assert.equal(random.data.count, 3)
  assert.equal(Object.hasOwn(random.data, 'candidates'), false)

  const view = await call(world.host, 'GET', '/outing')
  assert.equal(view.status, 200)
  assert.equal(view.data.today.plan.hasHiddenSeeds, true)
  assert.equal(view.data.today.plan.hiddenSeedCount, 3)
  assert.equal(view.data.today.plan.keyword, null)
  assert.equal(Object.hasOwn(view.data.today.plan, 'hiddenSeeds'), false)
  assert.equal(JSON.stringify(view.data).includes('hiddenSeeds":['), false)

  const cleared = await call(world.host, 'DELETE', '/outing/random')
  assert.equal(cleared.status, 200)
  assert.equal(cleared.data.hasHiddenSeeds, false)

  const today = await call(world.host, 'PUT', '/outing/today', { keyword: '' })
  assert.equal(today.data.keyword, null)

  const history = await call(world.host, 'GET', '/outing/history')
  assert.equal(history.status, 200)
  assert.deepEqual(history.data.items, [])
})

test('现在出门创建内部 outing 会话；预算耗尽返回 409', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const started = await call(world.host, 'POST', '/outing/run', {})
  assert.equal(started.status, 202)
  assert.equal(started.data.started, true)
  assert.equal(world.created.length, 1)

  const poor = makeWorld({ extra: { outingBudgetPerDayCny: 0 } })
  t.after(() => poor.cleanup())
  const blocked = await call(poor.host, 'POST', '/outing/run', {})
  assert.equal(blocked.status, 409)
  assert.equal(blocked.code, 'OUTING_BUDGET_EXHAUSTED')
})

test('GET /outing 预算摘要跟随配置', async t => {
  const world = makeWorld({
    extra: { outingBudgetPerDayCny: 2, outingBudgetPerTripCny: 0.5 },
  })
  t.after(() => world.cleanup())
  const result = await call(world.host, 'GET', '/outing')
  assert.equal(result.data.budget.enabled, true)
  assert.equal(result.data.budget.perDay, 2)
  assert.equal(result.data.budget.perTrip, 0.5)
  assert.equal(result.data.budget.remainingToday, 2)
  assert.equal(result.data.budget.limitForNextTrip, 0.5)
  assert.equal(result.data.config.outingRandomSource, 'corpus')
})

test('出门提示词 API：列表、保存、历史与恢复默认', async t => {
  const world = makeWorld()
  t.after(() => world.cleanup())
  const list = await call(world.host, 'GET', '/prompts/outing')
  assert.equal(list.status, 200)
  assert.equal(list.data.items.length, 5)
  assert.equal(list.data.homeReady, true)
  const current = list.data.items.find(item => item.id === 'scene.explore.given')
  const saved = await call(world.host, 'PUT', '/prompts/outing/scene.explore.given', {
    text: '先看两条再决定要不要继续。',
    revision: current.revision,
  })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.isCustom, true)
  assert.match(saved.data.previewTemplate, /\{\{editable\}\}/)

  const conflict = await call(world.host, 'PUT', '/prompts/outing/scene.explore.given', {
    text: '旧版本',
    revision: current.revision,
  })
  assert.equal(conflict.status, 409)

  const history = await call(world.host, 'GET', '/prompts/outing/scene.explore.given/history')
  assert.equal(history.status, 200)
  assert.ok(history.data.items.some(item => item.text === '先看两条再决定要不要继续。'))

  const reset = await call(world.host, 'DELETE', '/prompts/outing/scene.explore.given')
  assert.equal(reset.status, 200)
  assert.equal(reset.data.isCustom, false)
})
