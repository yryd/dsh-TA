import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import {
  OutingBudgetMonitor, abortOuting, cleanupOutings, clearActive, clearHiddenSeeds,
  ensurePlan, finishOuting, markActiveSpent, markPlanFinished, outingBudgetStatus, outingPlanPath,
  preflightBudget, planSummary, readHistory, readOutingActive, readOutingState, readPlan, readWindow,
  resetActiveSpent, resolveDirection,
  setHiddenSeeds, setTodayKeyword, startOuting, writeOutingState,
} from '../src/host/outing/index.js'
import { collectOutingMaterials } from '../src/host/maintenance/collect.js'
import { appendUsageRecord } from '../src/host/usage/ledger.js'
import { todayText } from '../src/host/storage/index.js'

function configFor(dir) {
  return normalizeConfig({ taHome: dir, timezone: 'Asia/Shanghai' })
}

test('start/finish 写新 frontmatter、inbox、history，并清 active', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-'))
  const config = configFor(dir)
  const started = startOuting(config, { keyword: '计算化学论坛', mode: 'explore', source: 'given' })
  assert.equal(started.started, true)
  assert.match(started.message, /出门开始/)
  const again = startOuting(config, { keyword: '第二个地方', mode: 'explore', source: 'given' })
  assert.equal(again.started, false)
  assert.match(again.message, /已有出门进行中/)

  const relative = finishOuting(config, {
    seen: '有人提到 VMD 的 Tcl 报错和 GPU 有关。',
    judgment: '这只能当线索，不能当事实。',
    followups: '回头查一下 VMD 版本。',
  }, { sessionId: 'session-1' })
  assert.match(relative, /^outings\/\d{4}-\d{2}-\d{2}-/)
  const body = readFileSync(join(dir, relative), 'utf8')
  assert.match(body, /^id: outing:[0-9a-f-]+$/m)
  assert.match(body, /^keyword: 计算化学论坛$/m)
  assert.match(body, /^mode: explore$/m)
  assert.match(body, /^source: given$/m)
  assert.match(body, /^provider: web$/m)
  assert.match(body, /^session_id: session-1$/m)
  assert.match(body, /^cost_cny: 0\.000000$/m)
  assert.match(body, /^budget_status: ok$/m)
  assert.match(body, /^untrusted: true$/m)
  assert.match(body, /## 看到/)
  assert.match(body, /## 我的判断/)
  assert.match(body, /## 跟进/)
  const inbox = readFileSync(join(dir, 'inbox', relative.split('/').at(-1)), 'utf8')
  assert.match(inbox, /VMD 版本/)
  assert.equal(readOutingActive(config), null)
  const history = readHistory(config)
  assert.equal(history[0].keyword, '计算化学论坛')
  assert.equal(history[0].costCny, 0)
  assert.equal(history[0].budgetStatus, 'ok')
})

test('4 次/天上限与跨天重置', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-limit-'))
  const config = configFor(dir)
  for (let index = 0; index < 4; index += 1) {
    const { trip } = startOuting(config, { keyword: `地方${index}`, mode: 'explore', source: 'given' })
    clearActive(config, trip.id)
  }
  assert.throws(() => startOuting(config, { keyword: '第五次', mode: 'explore', source: 'given' }), /次数已用完/)
  writeOutingState(config, {
    day: '2000-01-01',
    count: 4,
    active: { id: 'old', keyword: '旧', startedAt: new Date().toISOString(), date: '2000-01-01' },
  })
  const state = readOutingState(config)
  assert.equal(state.count, 0)
  assert.equal(state.active, null)
})

test('20 分钟陈旧 active 在下一次 start 时被清掉', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-stale-'))
  const config = configFor(dir)
  writeOutingState(config, {
    day: todayText(config),
    count: 1,
    active: {
      id: 'stale', keyword: '旧方向', mode: 'explore', source: 'given',
      startedAt: new Date(Date.now() - 21 * 60 * 1000).toISOString(),
      date: todayText(config), budgetLimitCny: null, spentCny: 0,
    },
  })
  const started = startOuting(config, { keyword: '新方向', mode: 'explore', source: 'given' })
  assert.equal(started.started, true)
  assert.equal(started.trip.keyword, '新方向')
  assert.equal(readOutingState(config).count, 2)
})

test('02:00 清理只删已回顾的更早日期记录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-cleanup-'))
  mkdirSync(join(dir, 'outings'), { recursive: true })
  mkdirSync(join(dir, 'diary'), { recursive: true })
  writeFileSync(join(dir, 'outings', '2026-12-01-old.md'), 'old')
  writeFileSync(join(dir, 'outings', '2026-12-02-current.md'), 'current')
  writeFileSync(join(dir, 'diary', '2026-12-01.md'), 'reviewed')
  const removed = cleanupOutings({ taHome: dir, timezone: 'Asia/Shanghai' })
  assert.equal(removed, 1)
  assert.equal(existsSync(join(dir, 'outings', '2026-12-01-old.md')), false)
  assert.equal(existsSync(join(dir, 'outings', '2026-12-02-current.md')), true)
})

test('旧记录 destination 兼容，collect 不产生 outing:outing:', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-compat-'))
  const config = configFor(dir)
  mkdirSync(join(dir, 'outings'), { recursive: true })
  writeFileSync(join(dir, 'outings', '2026-12-01-old.md'), [
    '---',
    'id: 11111111-1111-4111-8111-111111111111',
    'date: 2026-12-01',
    'destination: 旧公园',
    'untrusted: true',
    '---',
    '# 出门：旧公园',
  ].join('\n'))
  const history = readHistory(config)
  assert.equal(history[0].keyword, '旧公园')
  writeFileSync(join(dir, 'outings', '2026-12-02-new.md'), [
    '---',
    'id: outing:22222222-2222-4222-8222-222222222222',
    'date: 2026-12-02',
    'keyword: 新方向',
    'untrusted: true',
    '---',
    '# 出门：新方向',
  ].join('\n'))
  const materials = collectOutingMaterials(config)
  const ids = materials.map(item => item.id)
  assert.deepEqual(ids.filter(id => id.includes('outing:outing:')), [])
  assert.ok(ids.includes('outing:22222222-2222-4222-8222-222222222222'))
  assert.ok(ids.includes('outing:11111111-1111-4111-8111-111111111111'))
})

test('计划：有效窗口、随机时间、权重与隐藏候选摘要', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-plan-'))
  const config = configFor(dir)
  const window = readWindow(config)
  assert.equal(window.valid, true)
  assert.equal(window.start, '09:00')
  assert.ok(window.end <= '21:30')
  const earlyRitual = readWindow(normalizeConfig({
    taHome: dir, timezone: 'Asia/Shanghai', maintenanceTime: '08:00',
  }))
  assert.equal(earlyRitual.valid, true)
  assert.equal(earlyRitual.end, '21:30')
  const lateWindow = readWindow(normalizeConfig({
    taHome: dir, timezone: 'Asia/Shanghai',
    outingWindowStart: '22:00', outingWindowEnd: '23:30', jurisdictionOutingTime: '22:45',
  }))
  assert.equal(lateWindow.end, '22:44')

  const plan = ensurePlan(config, { random: () => 0.5 })
  assert.match(plan.at, /^\d{2}:\d{2}$/)
  assert.ok(plan.at >= window.start && plan.at <= window.end)
  assert.equal(readPlan(config).at, plan.at, '当天 at 不应重抽')

  writeFileSync(outingPlanPath(config), JSON.stringify({
    ...plan, at: '23:50', status: 'planned',
  }) + '\n')
  const replanned = ensurePlan(config, { random: () => 0.25 })
  assert.ok(replanned.at >= window.start && replanned.at < window.end, `at=${replanned.at}`)

  assert.equal(resolveDirection(config, { keyword: '城市菜市场', hiddenSeeds: [] }, { random: () => 0.1 }).source, 'given')
  assert.equal(resolveDirection(config, { keyword: null, hiddenSeeds: ['候选'] }, { random: () => 0.1 }).source, 'random')
  const deepenConfig = normalizeConfig({ taHome: dir, timezone: 'Asia/Shanghai', outingDeepenWeight: 100 })
  assert.equal(resolveDirection(deepenConfig, { keyword: null, hiddenSeeds: [] }, { random: () => 0.99 }).mode, 'deepen')
  const exploreConfig = normalizeConfig({ taHome: dir, timezone: 'Asia/Shanghai', outingDeepenWeight: 0 })
  assert.equal(resolveDirection(exploreConfig, { keyword: null, hiddenSeeds: [] }, { random: () => 0 }).mode, 'explore')

  const withSeeds = setHiddenSeeds(config, { candidates: ['甲', '乙', '丙'], seedSource: 'mixed' })
  assert.equal(withSeeds.hiddenSeeds.length, 3)
  const summary = planSummary(withSeeds)
  assert.equal(summary.hasHiddenSeeds, true)
  assert.equal(Object.hasOwn(summary, 'hiddenSeeds'), false)
  const cleared = setTodayKeyword(config, '新的关键词')
  assert.equal(cleared.keyword, '新的关键词')
  assert.equal(cleared.hiddenSeeds.length, 0)
  assert.equal(clearHiddenSeeds(config).hiddenSeeds.length, 0)
  assert.equal(withSeeds.keyword, null)
})

test('预算：pre-flight、实时 monitor 与中止记录', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-budget-'))
  const config = normalizeConfig({
    taHome: dir, timezone: 'Asia/Shanghai',
    outingBudgetPerDayCny: 0.3, outingBudgetPerTripCny: 0.3,
  })
  const { trip } = startOuting(config, { keyword: '预算', mode: 'explore', source: 'given', budgetLimitCny: 0.3 })
  const marked = config
  const { markActiveSpent } = await import('../src/host/outing/index.js')
  markActiveSpent(marked, trip.id, 0.1)
  let status = outingBudgetStatus(config)
  assert.equal(status.spentToday, 0.1)
  assert.ok(Math.abs(status.limitForNextTrip - 0.2) < 1e-9)
  assert.equal(preflightBudget(config).ok, true)
  markActiveSpent(config, trip.id, 0.4)
  status = outingBudgetStatus(config)
  assert.equal(status.remainingToday, 0)
  assert.equal(preflightBudget(config).ok, false)

  const calls = []
  const monitor = new OutingBudgetMonitor({
    config,
    sessionId: 'session-budget',
    tripId: trip.id,
    limitCny: 0.01,
    tokenCap: 1000,
    onExceeded: info => { calls.push(info) },
  })
  monitor.handle({ id: 'session-budget' }, {
    type: 'assistant/message',
    data: { usage: { inputTokens: 20000 }, message: { source: { model: 'deepseek-flash' } } },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls[0].status, 'exceeded')
  assert.ok(calls[0].costCny >= 0.01)

  const relative = abortOuting(config, {
    trip, sessionId: 'session-budget', status: 'exceeded',
    costCny: 0.02, budgetLimitCny: 0.3,
  })
  const body = readFileSync(join(dir, relative), 'utf8')
  assert.match(body, /^budget_status: exceeded$/m)
  assert.match(body, /未完成/)
  assert.equal(readOutingActive(config), null)
  const history = readHistory(config)
  assert.equal(history[0].budgetStatus, 'exceeded')
})

test('未定价模型达到 token 上限时触发 token-cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-token-'))
  const config = configFor(dir)
  const calls = []
  const monitor = new OutingBudgetMonitor({
    config,
    sessionId: 'session-token',
    limitCny: null,
    tokenCap: 1000,
    onExceeded: info => { calls.push(info) },
  })
  monitor.handle({ id: 'session-token' }, {
    type: 'assistant/message',
    data: { usage: { inputTokens: 1200 }, message: { source: { model: 'unknown-model' } } },
  })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls[0].status, 'token-cap')
})

test('turn 结束后 active 实时花费归零，避免 pre-flight 重复计', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-double-'))
  const config = normalizeConfig({
    taHome: dir, timezone: 'Asia/Shanghai',
    outingBudgetPerDayCny: 1, outingBudgetPerTripCny: 1,
  })
  const { trip } = startOuting(config, {
    keyword: '去重', mode: 'explore', source: 'given',
  }, { sessionId: 'session-double' })
  // 走 monitor 的写入路径：active 先记 0.02，随后 turn/end 把它归零。
  markActiveSpent(config, trip.id, 0.02)
  appendUsageRecord(config, {
    sessionId: 'session-double',
    turn: 1,
    category: 'outing',
    model: 'deepseek-flash',
    tokens: { uncachedInput: 20000, cacheRead: 0, cacheWrite: 0, output: 0 },
    costCny: 0.02,
  })
  resetActiveSpent(config, 'session-double')
  const status = outingBudgetStatus(config)
  assert.ok(Math.abs(status.spentToday - 0.02) < 1e-9, `spentToday=${status.spentToday}`)
  assert.ok(Math.abs(status.activeSpent) < 1e-9)
  assert.ok(Math.abs(readOutingActive(config).totalCostCny - 0.02) < 1e-9)
})

test('finish 记录与 history 使用累计实际花费', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-cost-'))
  const config = configFor(dir)
  const { trip } = startOuting(config, { keyword: '花费', mode: 'explore', source: 'given' })
  markActiveSpent(config, trip.id, 0.05)
  const relative = finishOuting(config, { seen: '看到', judgment: '判断' })
  const body = readFileSync(join(dir, relative), 'utf8')
  assert.match(body, /^cost_cny: 0\.050000$/m)
  assert.ok(Math.abs(readHistory(config)[0].costCny - 0.05) < 1e-9)
})

test('下一次出门关键词：跨天带过去，start/finish 后消费，跳过时保留', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-keyword-'))
  const config = configFor(dir)
  mkdirSync(join(dir, 'state'), { recursive: true })
  writeFileSync(outingPlanPath(config), JSON.stringify({
    date: '2000-01-01', at: '10:00', status: 'skipped', keyword: '跨天关键词', hiddenSeeds: [],
  }) + '\n')
  const carried = ensurePlan(config)
  assert.equal(carried.keyword, '跨天关键词')

  setTodayKeyword(config, '一次性关键词')
  startOuting(config, { keyword: '一次性关键词', mode: 'explore', source: 'given' })
  finishOuting(config, { seen: '看到', judgment: '判断' })
  assert.equal(readPlan(config).keyword, null)

  setTodayKeyword(config, '跳过保留')
  markPlanFinished(config, 'skipped', { reason: 'budget' })
  assert.equal(readPlan(config).keyword, '跳过保留')

  setTodayKeyword(config, '中止消费')
  const { trip } = startOuting(config, { keyword: '中止消费', mode: 'explore', source: 'given' })
  abortOuting(config, { trip, status: 'exceeded', costCny: 0.01 })
  assert.equal(readPlan(config).keyword, null)
})
