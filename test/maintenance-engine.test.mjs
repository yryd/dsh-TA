import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { MaintenanceEngine } from '../src/host/maintenance/engine.js'
import { readConsumption } from '../src/host/maintenance/consumption.js'
import { latestCompletion } from '../src/host/maintenance/completions.js'
import { readMaintenanceState } from '../src/host/maintenance/state.js'
import { readRuns } from '../src/host/maintenance/runs.js'
import { acquireMaintenanceLock } from '../src/host/maintenance/lock.js'
import { readSessionCursors } from '../src/host/maintenance/cursors.js'
import { todayText } from '../src/host/storage/index.js'
import { listReviewPrompts, writeReviewPrompt } from '../src/host/maintenance/review-prompts.js'
import { readTaskProfile, writeTaskProfile } from '../src/host/tasks/profiles.js'
import { readTaskComposition, writeTaskComposition } from '../src/host/tasks/composition.js'
import { ensureHome } from '../src/host/settings/home.js'

const RUN_DATE = '2026-12-04'
const NOW = Date.UTC(2026, 11, 4, 15, 5, 0) // 23:05 +08:00

const RECENT_OK = [
  '# 最近记着的事',
  '> 截至 2026-12-04。只放还热着的。',
  '',
  '## 还热着',
  '- 整理旧书时翻到高中笔记',
  '',
  '## 还没放下',
  '- 旧书店要关门',
  '',
  '## 当前在意',
  '- 想把纸箱里的东西分好类',
  '',
  '## 最近改变我的',
  '- 发现自己还是会为旧东西停下来',
  '',
  '## 还带着的上下文',
  '- 周末再去一趟旧书店',
].join('\n')

const SELF_OK = [
  '# 我现在的样子',
  '',
  '## 我的性子',
  '- 慢一点，但会做完',
  '',
  '## 我在意什么',
  '- 连续性',
  '',
  '## 我怎么说话做事',
  '- 直接',
  '',
  '## 我最近的变化',
  '- 开始主动整理旧物',
  '',
  '## 我如何看待这段生活',
  '- 日子在往前走',
].join('\n')

const USER_OK = [
  '# 我认识的这个人',
  '',
  '## 对方告诉我的',
  '- 喜欢青绿色',
  '',
  '## 我观察到的',
  '- 晚上更有精神',
  '',
  '## 我们之间',
  '- 说话不用太客气',
  '',
  '## 还不确定',
  '- 对旧书的具体偏好',
].join('\n')

function fixture({ configExtra = {}, scripts = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-engine-'))
  const config = normalizeConfig({
    taHome: home, timezone: 'Asia/Shanghai', maintenanceTime: '23:00', ...configExtra,
  })
  for (const dir of ['diary', 'outings', 'notes', 'state', 'self', '认识']) {
    mkdirSync(join(home, dir), { recursive: true })
  }
  writeFileSync(join(home, 'SOUL.md'), '# 我是谁\n\n## 我在意的事\n- 连续性\n- 真实\n')
  const calls = []
  const handlers = {
    'diary': () => ({ ok: true, text: '今天在家整理旧书，翻到高中时的笔记。', usage: { uncachedInput: 100, cacheRead: 0, cacheWrite: 0, output: 40 } }),
    'recent:judgment': () => ({ ok: true, text: '{"decision":"UPDATE","reason":"出现新的事","changes":["整理旧书"],"decay":[]}', usage: null }),
    'recent:writing': () => ({ ok: true, text: RECENT_OK, usage: null }),
    'self:judgment': () => ({ ok: true, text: '{"decision":"UPDATE","reason":"自我理解有变化","changes":["主动整理"],"decay":[]}', usage: null }),
    'self:writing': () => ({ ok: true, text: SELF_OK, usage: null }),
    'user:judgment': () => ({ ok: true, text: '{"decision":"UPDATE","reason":"稳定模式","changes":["喜欢青绿色"],"decay":[]}', usage: null }),
    'user:writing': () => ({ ok: true, text: USER_OK, usage: null }),
    'emotion': () => ({ ok: true, text: '{"update":false}', usage: null }),
    ...scripts,
  }
  const llm = {
    selection: { provider: 'deepseek-official', model: 'deepseek-flash' },
    available() { return this.selection },
    async call(params) {
      calls.push({
        stage: params.stage,
        system: params.system,
        input: params.input?.slice(0, 200),
        inputFull: params.input,
      })
      const handler = handlers[params.stage]
      if (!handler) throw new Error(`unexpected stage ${params.stage}`)
      return handler(params)
    },
  }
  const sessionQuery = {
    async filterSessions() { return [{ header: { id: 's1', cwd: home, agentPreset: 'ta', createdAt: 1 } }] },
    async listEvents() {
      return [
        { sessionId: 's1', seq: 1, type: 'user/message', time: Date.UTC(2026, 11, 4, 1, 0, 0), surface: 'model-context' },
        { sessionId: 's1', seq: 2, type: 'assistant/message', time: Date.UTC(2026, 11, 4, 1, 1, 0), surface: 'model-context' },
      ]
    },
    async readEvent({ seq }) {
      const event = seq === 1
        ? { type: 'user/message', seq: 1, time: Date.UTC(2026, 11, 4, 1, 0, 0), data: { role: 'user', id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: '今天想整理旧书' }] } }
        : { type: 'assistant/message', seq: 2, time: Date.UTC(2026, 11, 4, 1, 1, 0), data: { message: { role: 'assistant', id: 'a1', source: { kind: 'model' }, content: [{ type: 'text', text: '好啊' }] } } }
      return { target: event }
    },
  }
  const ctx = { get: name => (name === 'sessionQuery' ? sessionQuery : undefined) }
  const engine = new MaintenanceEngine({
    ctx, config, logger: { warn() {} }, llm,
    tickIntervalMs: 1e9, outingWaitMs: 0, now: () => NOW,
  })
  return { home, config, engine, llm, calls }
}

test('完整日常运行：日记 + RECENT 落盘，写 runs/消费/状态/游标', async () => {
  const { home, config, engine } = fixture()
  const started = engine.runNow({ nowMs: NOW })
  assert.equal(started.started, true)
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.equal(readFileSync(join(home, 'diary/2026-12-04.md'), 'utf8').trim(), '今天在家整理旧书，翻到高中时的笔记。')
  assert.match(readFileSync(join(home, 'RECENT-MEMORY.md'), 'utf8'), /整理旧书时翻到高中笔记/)

  const runs = readRuns(config)
  assert.equal(runs.length, 1)
  assert.equal(runs[0].status, 'ok')
  assert.equal(runs[0].runDate, '2026-12-04')
  assert.deepEqual(runs[0].artifacts.sort(), ['RECENT-MEMORY.md', 'diary/2026-12-04.md', 'self/ME.md', '认识/USER.md'])
  assert.ok(runs[0].stages.some(stage => stage.stage === 'emotion' && stage.status === 'skipped'))
  assert.ok(runs[0].usage.uncachedInput >= 100)
  assert.match(runs[0].promptRevision, /^sha256:[0-9a-f]{64}$/)
  assert.deepEqual(runs[0].promptOverrides, [])

  const consumption = readConsumption(config)
  const chatId = 'chat:s1:2026-12-04'
  assert.ok(consumption.materials[chatId].artifacts['diary/2026-12-04.md'])
  assert.ok(consumption.materials[chatId].artifacts['RECENT-MEMORY.md'])

  const state = readMaintenanceState(config)
  assert.equal(state.lastSuccessDate, '2026-12-04')
  assert.equal(state.attemptsToday, 1)
  assert.equal(state.currentRun, null)
  assert.equal(readSessionCursors(config).sessions.s1.lastSeq, 2)
  assert.equal(existsSync(join(home, 'state/maintenance.lock')), false)
})

test('判断为 NO_UPDATE 时不写文件、不消费该素材', async () => {
  const { home, config, engine } = fixture({
    scripts: {
      'recent:judgment': () => ({ ok: true, text: '{"decision":"NO_UPDATE","reason":"没有新事实"}' }),
    },
  })
  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.equal(existsSync(join(home, 'RECENT-MEMORY.md')), false)
  const consumption = readConsumption(config)
  assert.equal(consumption.materials['chat:s1:2026-12-04'].artifacts['RECENT-MEMORY.md'], undefined)
  assert.ok(consumption.materials['chat:s1:2026-12-04'].artifacts['diary/2026-12-04.md'])
  const run = readRuns(config)[0]
  const recent = run.stages.find(stage => stage.stage === 'recent')
  assert.equal(recent.decision, 'NO_UPDATE')
  assert.equal(recent.artifact, null)
})

test('判断 JSON 连续失败：保留旧 RECENT、记 partial、不写 lastSuccessDate', async () => {
  const { home, config, engine } = fixture({
    scripts: {
      'recent:judgment': () => ({ ok: true, text: '这不是 JSON' }),
    },
  })
  writeFileSync(join(home, 'RECENT-MEMORY.md'), '# 旧的 RECENT\n## 还热着\n- 旧内容\n')
  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'partial')
  assert.equal(result.success, false)
  assert.match(readFileSync(join(home, 'RECENT-MEMORY.md'), 'utf8'), /旧内容/)
  const state = readMaintenanceState(config)
  assert.equal(state.lastSuccessDate, null)
  assert.ok(state.nextRetryAt)
  const run = readRuns(config)[0]
  assert.equal(run.stages.find(stage => stage.stage === 'recent').status, 'failed')
})

test('日记写作不合格时保留旧文件，后续 RECENT 仍继续', async () => {
  const { home, config, engine } = fixture({
    scripts: {
      'diary': () => ({ ok: true, text: '作为 AI 我不能写日记' }),
    },
  })
  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'partial')
  assert.equal(existsSync(join(home, 'diary/2026-12-04.md')), false)
  assert.ok(existsSync(join(home, 'RECENT-MEMORY.md')))
})

test('模型 max-tokens 视为阶段失败', async () => {
  const { home, config, engine } = fixture({
    scripts: {
      'recent:judgment': () => ({ ok: false, code: 'MAX_TOKENS', message: 'max-tokens', usage: null }),
    },
  })
  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'partial')
  assert.equal(existsSync(join(home, 'RECENT-MEMORY.md')), false)
  const run = readRuns(config)[0]
  assert.equal(run.stages.find(stage => stage.stage === 'recent').error, 'MAX_TOKENS')
})

test('已有当天日记时跳过而不是覆盖', async () => {
  const { home, config, engine } = fixture()
  writeFileSync(join(home, 'diary/2026-12-04.md'), '更早写下的日记。\n')
  engine.runNow({ nowMs: NOW })
  await engine.whenIdle()
  assert.equal(readFileSync(join(home, 'diary/2026-12-04.md'), 'utf8').trim(), '更早写下的日记。')
  const run = readRuns(config)[0]
  assert.equal(run.stages.find(stage => stage.stage === 'diary').reason, 'diary-exists')
})

test('周更日自动写认识/USER 与 self/ME，并标记 weekly', async () => {
  // 2026-12-04 是周五；把 weeklyDay 设成周五
  const { home, config, engine } = fixture({ configExtra: { weeklyDay: 5 } })
  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.match(readFileSync(join(home, '认识/USER.md'), 'utf8'), /我认识的这个人/)
  assert.match(readFileSync(join(home, 'self/ME.md'), 'utf8'), /我现在的样子/)
  const state = readMaintenanceState(config)
  assert.equal(state.weekly.lastSuccessAnchor, '2026-12-04')
  const run = readRuns(config)[0]
  assert.ok(run.stages.some(stage => stage.stage === 'user' && stage.status === 'ok'))
  assert.ok(run.stages.some(stage => stage.stage === 'self' && stage.status === 'ok'))
})

test('非周更日可用 forceProfile 立即整理人物与自我', async () => {
  const { home, config, engine } = fixture({ configExtra: { weeklyDay: 0 } })
  engine.runNow({ nowMs: NOW, forceProfile: true })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.match(readFileSync(join(home, '认识/USER.md'), 'utf8'), /我认识的这个人/)
  assert.match(readFileSync(join(home, 'self/ME.md'), 'utf8'), /我现在的样子/)
  assert.equal(readMaintenanceState(config).weekly.lastSuccessAnchor, '2026-11-29')
})

test('薄触发运行写入 sessionId 完成记录', async () => {
  const { config, engine } = fixture()
  engine.runNow({ nowMs: NOW, triggerSessionId: 'session-trigger-test' })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const completion = latestCompletion(config, 'session-trigger-test')
  assert.equal(completion.success, true)
  assert.equal(completion.runId, result.runId)
})

test('锁被占用时跳过且不记一次运行', async () => {
  const { config, engine } = fixture()
  acquireMaintenanceLock(config, { runId: 'other', runDate: RUN_DATE })
  const result = engine.runNow({ nowMs: NOW })
  const finished = await engine.whenIdle()
  assert.equal(result.started, true)
  assert.equal(finished.skipped, 'locked')
  assert.equal(readRuns(config).length, 0)
})

test('辖区 outing 未结束时记录 outing-active 但继续跑', async () => {
  const { home, config, engine } = fixture()
  writeFileSync(join(home, 'state/outing.json'), JSON.stringify({
    day: todayText(config),
    count: 1,
    active: { id: 'x', destination: '辖区', startedAt: new Date(NOW).toISOString(), date: todayText(config) },
  }))
  engine.runNow({ nowMs: NOW })
  await engine.whenIdle()
  const run = readRuns(config)[0]
  const collect = run.stages.find(stage => stage.stage === 'collect')
  assert.equal(collect.decision, 'outing-active')
  assert.ok(existsSync(join(home, 'diary/2026-12-04.md')))
})

test('自定义回顾提示词进入模型调用，runs 记录 revision 与覆盖项', async () => {
  const { config, engine, calls } = fixture()
  const items = listReviewPrompts(config).items
  writeReviewPrompt(config, 'system.judgment', {
    text: '判断前先读最近的素材。',
    revision: items.find(item => item.id === 'system.judgment').revision,
  })
  writeReviewPrompt(config, 'target.recent.criteria', {
    text: '- 只有真正新的事才更新。',
    revision: items.find(item => item.id === 'target.recent.criteria').revision,
  })
  writeReviewPrompt(config, 'target.recent.context', {
    text: '写作时先看自定义上下文。',
    revision: items.find(item => item.id === 'target.recent.context').revision,
  })

  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')

  const judgmentCall = calls.find(call => call.stage === 'recent:judgment')
  assert.match(judgmentCall.system, /判断前先读最近的素材。/)
  assert.match(judgmentCall.system, /只输出 JSON/, '只读契约必须仍然追加')
  assert.match(judgmentCall.inputFull, /只有真正新的事才更新。/)

  const writingCall = calls.find(call => call.stage === 'recent:writing')
  assert.match(writingCall.inputFull, /写作时先看自定义上下文。/)
  assert.match(writingCall.inputFull, /本次材料与当前状态/)
  assert.match(writingCall.inputFull, /整理旧书/)

  const run = readRuns(config)[0]
  assert.match(run.promptRevision, /^sha256:[0-9a-f]{64}$/)
  assert.deepEqual(run.promptOverrides.sort(), ['system.judgment', 'target.recent.context', 'target.recent.criteria'])
})

test('tick 依据状态机触发，成功后当天不再触发', async () => {
  const { engine, config } = fixture()
  const before = await engine.tick(Date.UTC(2026, 11, 4, 10, 0, 0))
  assert.equal(before.skipped, 'before-time')
  const started = await engine.tick(NOW)
  assert.equal(started.started, true)
  await engine.whenIdle()
  const after = await engine.tick(NOW + 60_000)
  assert.equal(after.skipped, 'already-succeeded')
  assert.equal(readMaintenanceState(config).lastSuccessDate, '2026-12-04')
})

test('手动运行在当天已成功后仍可触发', async () => {
  const { engine, config } = fixture()
  engine.runNow({ nowMs: NOW })
  await engine.whenIdle()
  const state = readMaintenanceState(config)
  state.lastSuccessDate = '2026-12-04'
  writeFileSync(join(config.taHome, 'state/maintenance-state.json'), JSON.stringify(state))
  const again = engine.runNow({ nowMs: NOW + 60_000 })
  assert.equal(again.started, true)
  await engine.whenIdle()
})

test('按目标运行只写选中项，不推进每日/周更状态，也不推进游标', async () => {
  const { home, config, engine } = fixture()
  const cursorsBefore = readSessionCursors(config)
  const started = engine.runNow({ nowMs: NOW, targets: ['self'] })
  assert.equal(started.started, true)
  assert.deepEqual(started.targets, ['self'])
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.deepEqual(result.targets, ['self'])
  assert.ok(existsSync(join(home, 'self/ME.md')))
  assert.equal(existsSync(join(home, 'diary/2026-12-04.md')), false)
  assert.equal(existsSync(join(home, 'RECENT-MEMORY.md')), false)
  assert.deepEqual(readSessionCursors(config), cursorsBefore)

  const state = readMaintenanceState(config)
  assert.equal(state.lastSuccessDate, null)
  assert.equal(state.lastRun.kind, 'manual-targets')
  assert.deepEqual(state.lastRun.targets, ['self'])
  assert.equal(state.weekly.lastSuccessAnchor, null)

  const run = readRuns(config)[0]
  assert.deepEqual(run.targets, ['self'])
  const stages = Object.fromEntries(run.stages.map(stage => [stage.stage, stage]))
  assert.equal(stages.emotion.status, 'skipped')
  assert.equal(stages.diary.status, 'skipped')
  assert.equal(stages.recent.status, 'skipped')
  assert.equal(stages.self.status, 'ok')
  assert.equal(stages.user.status, 'skipped')
})

test('回顾素材选择器实际决定判断/写作收到的素材', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  writeFileSync(join(home, 'notes/note.md'), '笔记里的新素材\n')
  const before = readTaskProfile(config, 'review.recent')
  writeTaskProfile(config, 'review.recent', {
    types: ['note'],
    maxChars: 2000,
  }, { revision: before.revision })

  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const judgment = calls.find(call => call.stage === 'recent:judgment')
  assert.match(judgment.inputFull, /笔记里的新素材/)
  assert.doesNotMatch(judgment.inputFull, /今天想整理旧书/)
  const writing = calls.find(call => call.stage === 'recent:writing')
  assert.match(writing.inputFull, /笔记里的新素材/)
})

test('日记素材选择器决定日记阶段收到的素材', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  writeFileSync(join(home, 'notes/note.md'), '日记只应看到这条笔记\n')
  const before = readTaskProfile(config, 'diary')
  writeTaskProfile(config, 'diary', {
    types: ['note'],
    maxChars: 2000,
  }, { revision: before.revision })

  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const diary = calls.find(call => call.stage === 'diary')
  assert.match(diary.inputFull, /日记只应看到这条笔记/)
  assert.doesNotMatch(diary.inputFull, /今天想整理旧书/)
})

test('情绪素材方案 days7 会使用窗口内旧 appraisal 并运行情绪阶段', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  writeFileSync(join(home, 'state/appraisals.jsonl'), [
    JSON.stringify({
      id: 'appraisal:old',
      at: '2026-12-03T10:00:00+08:00',
      event: '昨天留下的情绪',
      why: '还在影响今天',
      label: '余波',
      valence: -0.2,
      energy: 0.5,
      attention: 0.7,
    }),
  ].join('\n') + '\n')
  const before = readTaskProfile(config, 'review.emotion')
  writeTaskProfile(config, 'review.emotion', { timeRange: 'days7' }, { revision: before.revision })

  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const stage = readRuns(config)[0].stages.find(item => item.stage === 'emotion')
  assert.equal(stage.status, 'ok')
  assert.ok(calls.some(call => call.stage === 'emotion'))
})

test('按目标运行日记只写 diary', async () => {
  const { home, engine } = fixture()
  engine.runNow({ nowMs: NOW, targets: ['diary'] })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.ok(existsSync(join(home, 'diary/2026-12-04.md')))
  assert.equal(existsSync(join(home, 'RECENT-MEMORY.md')), false)
  assert.equal(existsSync(join(home, 'self/ME.md')), false)
})

test('回顾输入内容项实际决定判断/写作输入', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  const composition = readTaskComposition(config, 'review')
  const paths = Object.fromEntries(composition.paths.map(path => [path.id, path.blocks]))
  paths['review.recent.judgment'] = paths['review.recent.judgment'].map(block => (
    block.id === 'criteria' ? { ...block, enabled: false } : block
  ))
  writeTaskComposition(config, 'review', { paths }, { revision: composition.revision })

  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const judgment = calls.find(call => call.stage === 'recent:judgment')
  assert.doesNotMatch(judgment.inputFull, /更新标准/)
  assert.match(judgment.inputFull, /候选素材/)
})

test('日记输入内容项实际决定日记输入', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  const composition = readTaskComposition(config, 'diary')
  const paths = Object.fromEntries(composition.paths.map(path => [path.id, path.blocks]))
  paths.diary = paths.diary.map(block => block.id === 'date' ? { ...block, enabled: false } : block)
  writeTaskComposition(config, 'diary', { paths }, { revision: composition.revision })

  engine.runNow({ nowMs: NOW })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const diary = calls.find(call => call.stage === 'diary')
  assert.doesNotMatch(diary.inputFull, /今天是 2026-12-04/)
})

test('关闭日记素材块：模型看不到素材，日记跳过且账本不记消费', async () => {
  const { home, config, engine } = fixture()
  ensureHome(home)
  const composition = readTaskComposition(config, 'diary')
  const paths = Object.fromEntries(composition.paths.map(path => [path.id, path.blocks]))
  paths.diary = paths.diary.map(block => (
    block.id === 'materials' ? { ...block, enabled: false } : block
  ))
  writeTaskComposition(config, 'diary', { paths }, { revision: composition.revision })

  engine.runNow({ nowMs: NOW, targets: ['diary'] })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  assert.equal(existsSync(join(home, 'diary/2026-12-04.md')), false)
  const stage = result.stages.find(item => item.stage === 'diary')
  assert.equal(stage.status, 'skipped')
  assert.equal(stage.reason, 'no-evidence')

  const consumption = readConsumption(config)
  assert.equal(consumption.materials['chat:s1:2026-12-04'], undefined)
})

test('关闭判断素材块：回顾跳过且不消费；只关闭写作素材块仍保留判断证据', async () => {
  {
    const { home, config, engine } = fixture()
    ensureHome(home)
    const composition = readTaskComposition(config, 'review')
    const paths = Object.fromEntries(composition.paths.map(path => [path.id, path.blocks]))
    paths['review.recent.judgment'] = paths['review.recent.judgment'].map(block => (
      block.id === 'materials' ? { ...block, enabled: false } : block
    ))
    writeTaskComposition(config, 'review', { paths }, { revision: composition.revision })

    engine.runNow({ nowMs: NOW, targets: ['recent'] })
    const result = await engine.whenIdle()
    assert.equal(result.status, 'ok')
    assert.equal(existsSync(join(home, 'RECENT-MEMORY.md')), false)
    const stage = result.stages.find(item => item.stage === 'recent')
    assert.equal(stage.status, 'skipped')
    assert.equal(stage.reason, 'no-evidence')
    assert.equal(readConsumption(config).materials['chat:s1:2026-12-04'], undefined)
  }
  {
    const { home, config, engine, calls } = fixture()
    ensureHome(home)
    const composition = readTaskComposition(config, 'review')
    const paths = Object.fromEntries(composition.paths.map(path => [path.id, path.blocks]))
    paths['review.recent.writing'] = paths['review.recent.writing'].map(block => (
      block.id === 'materials' ? { ...block, enabled: false } : block
    ))
    writeTaskComposition(config, 'review', { paths }, { revision: composition.revision })

    engine.runNow({ nowMs: NOW, targets: ['recent'] })
    const result = await engine.whenIdle()
    assert.equal(result.status, 'ok')
    assert.ok(existsSync(join(home, 'RECENT-MEMORY.md')))
    const judgment = calls.find(call => call.stage === 'recent:judgment')
    const writing = calls.find(call => call.stage === 'recent:writing')
    assert.match(judgment.inputFull, /今天想整理旧书/)
    assert.doesNotMatch(writing.inputFull, /今天想整理旧书/)

    const entry = readConsumption(config).materials['chat:s1:2026-12-04']
    assert.equal(entry.artifacts['RECENT-MEMORY.md'].verified, true)
    assert.equal(entry.artifacts['RECENT-MEMORY.md'].step, 'recent')
  }
})

test('日记素材类型与 sourceIds 解耦：扩展到 appraisal 后账本记实际素材', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  writeFileSync(join(home, 'state/appraisals.jsonl'), [
    JSON.stringify({
      id: 'appraisal:diary-evidence',
      at: '2026-12-04T10:00:00+08:00',
      event: '今天留意到窗外的海风',
      why: '想把这种感觉写下来',
      label: '安静',
      valence: 0.2,
      energy: 0.5,
      attention: 0.7,
    }),
  ].join('\n') + '\n')
  const before = readTaskProfile(config, 'diary')
  writeTaskProfile(config, 'diary', { types: ['appraisal'] }, { revision: before.revision })

  engine.runNow({ nowMs: NOW, targets: ['diary'] })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const diary = calls.find(call => call.stage === 'diary')
  assert.match(diary.inputFull, /今天留意到窗外的海风/)
  const entry = readConsumption(config).materials['appraisal:diary-evidence']
  assert.equal(entry.artifacts['diary/2026-12-04.md'].verified, true)
})

test('公共候选不再按 12k 提前裁剪：大出门原文不会挤掉用户选中的便笺', async () => {
  const { home, config, engine, calls } = fixture()
  ensureHome(home)
  writeFileSync(join(home, 'outings/2026-12-04-big.md'), [
    '---',
    'id: outing:big',
    'date: 2026-12-04',
    'keyword: 大材料',
    '---',
    '',
    '出'.repeat(11900),
    '',
  ].join('\n'))
  writeFileSync(join(home, 'notes/note.md'), `${'用户选中的便笺：海边植物。'.repeat(15)}\n`)
  const before = readTaskProfile(config, 'diary')
  writeTaskProfile(config, 'diary', {
    types: ['note'],
    maxChars: 12000,
  }, { revision: before.revision })

  engine.runNow({ nowMs: NOW, targets: ['diary'] })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const diary = calls.find(call => call.stage === 'diary')
  assert.match(diary.inputFull, /用户选中的便笺：海边植物/)
  assert.doesNotMatch(diary.inputFull, /出出出出/)
})

test('情绪更新只消费真正进入请求的 appraisal，并关联 mood.json', async () => {
  const { home, config, engine } = fixture({
    scripts: {
      emotion: () => ({
        ok: true,
        text: '{"update":true,"label":"安静","valence":0.2,"energy":0.5,"attention":0.7,"reason":"有变化"}',
        usage: null,
      }),
    },
  })
  writeFileSync(join(home, 'state/appraisals.jsonl'), [
    JSON.stringify({
      id: 'appraisal:emotion-1',
      at: '2026-12-04T10:00:00+08:00',
      event: '窗外的海风',
      why: '让人安静',
      label: '安静',
      valence: 0.2,
      energy: 0.5,
      attention: 0.7,
    }),
  ].join('\n') + '\n')
  engine.runNow({ nowMs: NOW, targets: ['emotion'] })
  const result = await engine.whenIdle()
  assert.equal(result.status, 'ok')
  const entry = readConsumption(config).materials['appraisal:emotion-1']
  assert.equal(entry.artifacts['state/mood.json'].verified, true)
  assert.equal(entry.artifacts['state/mood.json'].step, 'emotion')
})
