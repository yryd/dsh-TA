import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { dispatch } from '../src/host/settings/routes.js'
import { getTaskDefinition, listTaskSummaries } from '../src/host/tasks/registry.js'
import {
  DEFAULT_TASK_PROFILES, readTaskProfile, readTaskProfiles, resetTaskProfile, selectTaskMaterials,
  taskProfilesHomeReady, writeTaskProfile,
} from '../src/host/tasks/profiles.js'
import {
  readTaskComposition, resetTaskComposition, writeTaskComposition,
} from '../src/host/tasks/composition.js'
import { composeSessionContext } from '../src/host/tasks/context.js'
import { readTaskPreview } from '../src/host/tasks/preview.js'
import { readSessionCursors, writeSessionCursors } from '../src/host/maintenance/cursors.js'
import { addLocalDays, todayText } from '../src/host/storage/index.js'

function makeWorld() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-tasks-'))
  const home = join(root, 'home')
  ensureHome(home)
  const config = normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' })
  const host = {
    config,
    ctx: { get: () => undefined },
    logger: { warn() {}, info() {}, error() {} },
  }
  return { root, home, config, host, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

async function api(world, method, path, body) {
  const result = await dispatch(world.host, { method, path, body })
  return result.payload.data
}

function material(kind, date, consumed = false) {
  return {
    id: `${kind}:${date}`,
    kind,
    date,
    text: `${kind} ${date}`,
    chars: 10,
    consumedFor: consumed ? ['diary/2026-12-06.md'] : [],
  }
}

test('任务注册表只有 5 个任务，回顾判断/写作属于同一阶段', () => {
  const tasks = listTaskSummaries()
  assert.deepEqual(tasks.map(task => task.id), ['chat', 'review', 'diary', 'workspace', 'outing'])
  const review = getTaskDefinition('review')
  assert.deepEqual(review.stages.map(stage => stage.id), ['emotion', 'recent', 'self', 'user'])
  assert.equal(review.stages.find(stage => stage.id === 'recent').kind, 'judgment-writing')
  assert.equal(review.stages.find(stage => stage.id === 'self').optional, 'weekly')
  assert.equal(getTaskDefinition('unknown'), null)
})

test('素材方案默认值和 home 覆盖、revision 冲突与恢复', () => {
  const world = makeWorld()
  try {
    assert.equal(taskProfilesHomeReady(world.config), true)
    const all = readTaskProfiles(world.config)
    assert.equal(all.homeReady, true)
    assert.deepEqual(all.profiles['review.recent'].types, DEFAULT_TASK_PROFILES['review.recent'].types)
    assert.equal(all.custom.length, 0)

    const current = readTaskProfile(world.config, 'review.recent')
    const saved = writeTaskProfile(world.config, 'review.recent', {
      timeRange: 'days7',
      types: ['chat', 'outing'],
      includeConsumed: false,
      maxChars: 8000,
    }, { revision: current.revision })
    assert.equal(saved.profile.timeRange, 'days7')
    assert.deepEqual(saved.profile.types, ['chat', 'outing'])
    assert.equal(saved.isCustom, true)

    assert.throws(() => writeTaskProfile(world.config, 'review.recent', {
      maxChars: 6000,
    }, { revision: current.revision }), error => error.status === 409)

    const reset = resetTaskProfile(world.config, 'review.recent', { revision: saved.revision })
    assert.equal(reset.isCustom, false)
    assert.equal(reset.profile.timeRange, DEFAULT_TASK_PROFILES['review.recent'].timeRange)
  } finally {
    world.cleanup()
  }
})

test('素材选择：类型、时间范围、已消费与默认值', () => {
  const world = makeWorld()
  try {
    const materials = [
      material('chat', '2026-12-06'),
      material('chat', '2026-12-01'),
      material('outing', '2026-12-06'),
      material('diary', '2026-12-04'),
      material('note', null),
      material('chat', '2026-12-06', true),
    ]
    const recent = selectTaskMaterials(world.config, 'review.recent', materials, { runDate: '2026-12-06' })
    assert.deepEqual(recent.map(item => item.id), ['chat:2026-12-06', 'outing:2026-12-06', 'note:null', 'chat:2026-12-06'])

    const self = selectTaskMaterials(world.config, 'review.self', materials, { runDate: '2026-12-06' })
    assert.ok(self.some(item => item.kind === 'diary'))
    assert.ok(self.some(item => item.id === 'chat:2026-12-01'))

    const before = readTaskProfile(world.config, 'review.recent')
    writeTaskProfile(world.config, 'review.recent', { includeConsumed: false }, { revision: before.revision })
    const withoutConsumed = selectTaskMaterials(world.config, 'review.recent', materials, { runDate: '2026-12-06' })
    assert.equal(withoutConsumed.some(item => item.consumedFor.length > 0), false)

  } finally {
    world.cleanup()
  }
})

test('任务 API：列表、详情、素材保存/恢复与非法任务', async () => {
  const world = makeWorld()
  try {
    const list = await api(world, 'GET', '/tasks')
    assert.equal(list.tasks.length, 5)
    assert.equal(list.homeReady, true)

    const detail = await api(world, 'GET', '/tasks/review')
    assert.equal(detail.task.id, 'review')
    assert.equal(detail.stages.find(stage => stage.id === 'self').materials.key, 'review.self')
    assert.ok(detail.prompts.some(prompt => prompt.id === 'review.system'))

    const diaryDetail = await api(world, 'GET', '/tasks/diary')
    const diarySystem = diaryDetail.prompts.find(prompt => prompt.id === 'review.system')
    const diaryTarget = diaryDetail.prompts.find(prompt => prompt.id === 'review.target')
    assert.deepEqual(diarySystem.items.map(item => item.id), ['system.diary'])
    assert.deepEqual(diaryTarget.items.map(item => item.id), ['target.diary.criteria', 'target.diary.context'])

    const current = detail.stages.find(stage => stage.id === 'recent').materials
    const saved = await api(world, 'PUT', '/tasks/profiles/review.recent', {
      revision: list.profileRevision,
      profile: { maxChars: 9000, types: ['chat', 'outing'] },
    })
    assert.equal(saved.profile.maxChars, 9000)
    assert.deepEqual(saved.profile.types, ['chat', 'outing'])

    const reset = await api(world, 'POST', '/tasks/profiles/review.recent/reset', {
      revision: saved.revision,
    })
    assert.equal(reset.isCustom, false)
    assert.equal(reset.profile.maxChars, current.default.maxChars)

    await assert.rejects(() => api(world, 'PUT', '/tasks/profiles/review.recent', {
      revision: reset.revision,
      profile: { timeRange: 'bogus' },
    }), error => error.status === 400)

    await assert.rejects(() => api(world, 'GET', '/tasks/nope'), error => error.status === 404)
  } finally {
    world.cleanup()
  }
})

test('任务完整提示词：按当前快照与所选路径拼装，不再有样例模式', async () => {
  const world = makeWorld()
  try {
    writeFileSync(join(world.home, 'notes/note.md'), '今晚想整理旧书。\n')
    const review = await api(world, 'POST', '/tasks/review/preview', { step: 'recent' })
    assert.equal(review.mode, 'current')
    assert.equal(review.step, 'recent')
    assert.deepEqual(review.options.map(item => item.id), ['emotion', 'recent', 'self', 'user'])
    assert.equal(review.stages.length, 1)
    const recent = review.stages[0]
    assert.equal(recent.id, 'recent')
    assert.deepEqual(recent.sections.map(item => item.role), ['system', 'user', 'system', 'user'])
    assert.match(recent.sections[0].text, /JSON/)
    assert.equal(recent.sections[3].kind, 'waiting')
    assert.equal(recent.sections[0].editable, true)
    assert.equal(recent.sections[1].editable, false)
    assert.equal(recent.sections[2].editable, true)
    assert.equal(recent.sections[3].editable, false)
    assert.ok(recent.usedMaterialIds.length > 0)
    assert.equal(review.rules.kind, 'direct')
    assert.match(review.rules.text, /还热着/)
    assert.doesNotMatch(review.rules.text, /ta_capabilities/)
    assert.ok(review.stats.chars > 0)

    const chat = await api(world, 'POST', '/tasks/chat/preview', { step: 'heartbeat' })
    assert.equal(chat.step, 'heartbeat')
    assert.deepEqual(chat.stages.map(stage => stage.id), ['heartbeat'])
    assert.ok(chat.sections.some(item => item.id === 'context.soul'))
    assert.ok(chat.sections.some(item => item.id === 'tools'))
    assert.ok(chat.sections.some(item => item.id === 'context.rules'))
    const emptySelf = chat.sections.find(item => item.id === 'context.self')
    assert.equal(emptySelf?.empty, true)
    assert.equal(emptySelf?.text, '')
    assert.equal(emptySelf?.editable, false)
    assert.equal(chat.sections.find(item => item.id === 'context.soul').editable, false)
    assert.equal(chat.rules.kind, 'session')
    assert.match(chat.rules.text, /ta_capabilities/)

    for (const id of ['diary', 'workspace', 'outing']) {
      const preview = await api(world, 'POST', `/tasks/${id}/preview`, {})
      assert.equal(preview.taskId, id)
      assert.ok(preview.stages.length > 0)
      assert.equal(preview.mode, 'current')
    }
    await assert.rejects(() => api(world, 'GET', '/tasks/nope/preview'), error => error.status === 404)
    await assert.rejects(
      () => api(world, 'POST', '/tasks/outing/preview', { step: 'nope' }),
      error => error.status === 400,
    )
  } finally {
    world.cleanup()
  }
})

test('完整提示词聊天素材与正式运行一样按游标增量读取，且不推进游标', async () => {
  const world = makeWorld()
  try {
    writeSessionCursors(world.config, { version: 1, sessions: { s1: { lastSeq: 5, at: '2026-12-07T00:00:00Z' } } })
    const events = [1, 2, 3, 4, 5, 6].map(seq => ({
      sessionId: 's1',
      seq,
      type: seq % 2 === 1 ? 'user/message' : 'assistant/message',
      time: Date.now(),
      surface: 'model-context',
    }))
    const query = {
      async filterSessions() {
        return [{ header: { id: 's1', cwd: world.home, agentPreset: 'ta', createdAt: 1 } }]
      },
      async listEvents() { return events },
      async readEvent({ seq }) {
        if (seq % 2 === 1) {
          return {
            target: {
              type: 'user/message',
              seq,
              time: Date.now(),
              data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `seq-${seq}` }] },
            },
          }
        }
        return {
          target: {
            type: 'assistant/message',
            seq,
            time: Date.now(),
            data: { message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: `seq-${seq}` }] } },
          },
        }
      },
    }
    const host = {
      config: world.config,
      ctx: { get: name => (name === 'sessionQuery' ? query : undefined) },
      logger: { warn() {} },
    }
    const preview = await readTaskPreview(host, 'diary', {})
    const input = preview.stages[0].sections.find(item => item.kind === 'input')?.text ?? ''
    assert.match(input, /seq-6/)
    assert.doesNotMatch(input, /seq-1|seq-5/)
    assert.equal(readSessionCursors(world.config).sessions.s1.lastSeq, 5)
  } finally {
    world.cleanup()
  }
})

test('回顾完整提示词按目标时间范围读取宽窗口素材', async () => {
  const world = makeWorld()
  try {
    const yesterday = addLocalDays(todayText(world.config), -1)
    writeFileSync(join(world.home, `diary/${yesterday}.md`), '昨天留下的宽窗口素材。\n')
    const preview = await api(world, 'POST', '/tasks/review/preview', { step: 'self' })
    const stage = preview.stages[0]
    assert.equal(stage.id, 'self')
    assert.equal(stage.status, 'waiting')
    const input = stage.sections.find(item => item.kind === 'input')?.text ?? ''
    assert.match(input, /昨天留下的宽窗口素材/)
  } finally {
    world.cleanup()
  }
})

test('任务完整提示词只读：草稿进入响应，但提示词组成/素材/提示词/主题均不落盘', async () => {
  const world = makeWorld()
  try {
    writeFileSync(join(world.home, 'notes/note.md'), '完整提示词用的便笺。\n')
    const compositionBefore = await api(world, 'GET', '/tasks/review/prompt-layout')
    const profileBefore = await api(world, 'GET', '/tasks/diary')
    const profileRevision = profileBefore.profileRevision
    const reviewPromptsBefore = await api(world, 'GET', '/prompts/review')

    const review = await api(world, 'POST', '/tasks/review/preview', {
      step: 'recent',
      draft: {
        paths: {
          'review.recent.judgment': compositionBefore.paths
            .find(path => path.id === 'review.recent.judgment').blocks
            .map(block => (block.id === 'materials' ? { ...block, enabled: false } : block)),
        },
        prompts: {
          review: { 'system.judgment': '这次判断使用未保存的草稿系统提示。' },
        },
      },
    })
    assert.equal(review.draftApplied.layout, true)
    assert.equal(review.draftApplied.prompts, true)
    assert.equal(review.stages[0].status, 'skipped')
    assert.equal(review.stages[0].reason, 'no-evidence')

    const compositionAfter = await api(world, 'GET', '/tasks/review/prompt-layout')
    assert.deepEqual(
      compositionAfter.paths.find(path => path.id === 'review.recent.judgment').blocks,
      compositionBefore.paths.find(path => path.id === 'review.recent.judgment').blocks,
    )
    const reviewPromptsAfter = await api(world, 'GET', '/prompts/review')
    assert.equal(reviewPromptsAfter.revision, reviewPromptsBefore.revision)

    const diary = await api(world, 'POST', '/tasks/diary/preview', {
      draft: { profiles: { diary: { types: [], timeRange: 'day', includeConsumed: true, maxChars: 12000 } } },
    })
    assert.equal(diary.draftApplied.materials, true)
    assert.equal(diary.stages[0].status, 'skipped')
    const diaryAfter = await api(world, 'GET', '/tasks/diary')
    assert.equal(diaryAfter.profileRevision, profileRevision)

    const outing = await api(world, 'POST', '/tasks/outing/preview', {
      step: 'given',
      draft: { theme: '海边植物' },
    })
    assert.equal(outing.draftApplied.theme, true)
    assert.equal(outing.stages[0].theme.value, '海边植物')
    assert.match(outing.stages[0].sections[0].text, /海边植物/)
    assert.equal(outing.stages[0].sections[0].editable, false)
    assert.equal(outing.stages[0].sections.find(item => item.source.startsWith('outing:scene.')).editable, true)
    assert.equal(existsSync(join(world.home, 'state/outing-plan.json')), false)
  } finally {
    world.cleanup()
  }
})

test('外出完整提示词不初始化历史索引；隐藏候选只给数量', async () => {
  const world = makeWorld()
  try {
    writeFileSync(join(world.home, 'outings/2026-12-01-old.md'), [
      '---',
      'id: outing:old',
      'date: 2026-12-01',
      'keyword: 旧书修复',
      '---',
      '',
      '正文',
      '',
    ].join('\n'))
    const deepen = await api(world, 'POST', '/tasks/outing/preview', { step: 'deepen' })
    assert.equal(deepen.stages[0].status, 'ready')
    assert.match(deepen.stages[0].sections[0].text, /旧书修复/)
    assert.equal(existsSync(join(world.home, 'state/outing-history.json')), false)

    writeFileSync(join(world.home, 'state/outing-plan.json'), JSON.stringify({
      date: todayText(world.config),
      status: 'planned',
      hiddenSeeds: ['隐藏甲', '隐藏乙', '隐藏丙'],
      keyword: null,
    }))
    const random = await api(world, 'POST', '/tasks/outing/preview', { step: 'random' })
    assert.equal(random.stages[0].hiddenCandidates.count, 3)
    const allText = random.stages[0].sections.map(item => item.text).join('\n')
    assert.doesNotMatch(allText, /隐藏甲|隐藏乙|隐藏丙/)
  } finally {
    world.cleanup()
  }
})

function snapshotTree(root) {
  const result = {}
  function walk(relative) {
    const directory = relative ? join(root, relative) : root
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const next = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(next)
      } else {
        const stat = statSync(join(root, next))
        result[next] = `${stat.mtimeMs}:${stat.size}`
      }
    }
  }
  walk('')
  return result
}

test('任务完整提示词零写入：所有路径完整提示词前后文件列表与 mtime 不变', async () => {
  const world = makeWorld()
  try {
    writeFileSync(join(world.home, 'notes/note.md'), '完整提示词不应消费这条笔记。\n')
    writeFileSync(join(world.home, 'outings/2026-12-01-old.md'), [
      '---', 'id: outing:old', 'date: 2026-12-01', 'keyword: 旧书修复', '---', '旧原文',
    ].join('\n'))
    writeFileSync(join(world.home, 'state/outing-plan.json'), JSON.stringify({
      date: todayText(world.config),
      status: 'planned',
      keyword: '海边植物',
      hiddenSeeds: ['甲', '乙'],
    }))
    const before = snapshotTree(world.home)
    for (const [id, steps] of [
      ['review', ['emotion', 'recent', 'self', 'user']],
      ['diary', ['diary']],
      ['outing', ['given', 'random', 'deepen']],
      ['workspace', ['jurisdiction']],
      ['chat', ['user', 'heartbeat', 'say']],
    ]) {
      for (const step of steps) {
        const preview = await api(world, 'POST', `/tasks/${id}/preview`, { step })
        assert.equal(preview.taskId, id)
      }
    }
    assert.deepEqual(snapshotTree(world.home), before)
    assert.equal(existsSync(join(world.home, 'state/outing-history.json')), false)
  } finally {
    world.cleanup()
  }
})

test('旧提示词组成文件与旧 API 不兼容；新文件为 task-prompt-layout.json', async () => {
  const world = makeWorld()
  try {
    const oldPath = join(world.home, 'state/task-compositions.json')
    const oldContent = JSON.stringify({
      version: 1,
      revision: 'old',
      paths: { chat: [{ id: 'soul', enabled: false, order: 9 }] },
    }, null, 2) + '\n'
    writeFileSync(oldPath, oldContent)
    const initial = readTaskComposition(world.config, 'chat')
    assert.equal(initial.paths[0].blocks.find(block => block.id === 'soul').enabled, true)
    assert.equal(readFileSync(oldPath, 'utf8'), oldContent)

    const paths = Object.fromEntries(initial.paths.map(path => [path.id, path.blocks]))
    writeTaskComposition(world.config, 'chat', { paths }, { revision: initial.revision })
    assert.ok(existsSync(join(world.home, 'state/task-prompt-layout.json')))
    assert.equal(readFileSync(oldPath, 'utf8'), oldContent)
    await assert.rejects(
      () => api(world, 'GET', '/tasks/review/composition'),
      error => error.status === 404,
    )
  } finally {
    world.cleanup()
  }
})

test('提示词组成：默认块、锁定块、顺序覆盖与恢复默认', () => {
  const world = makeWorld()
  try {
    const initial = readTaskComposition(world.config, 'chat')
    assert.deepEqual(initial.paths.map(path => path.id), ['chat', 'chat.heartbeat', 'chat.say'])
    const blocks = initial.paths[0].blocks
    assert.deepEqual(blocks.map(block => block.id), [
      'soul', 'self', 'recent', 'user', 'address', 'rules', 'mood',
    ])
    assert.equal(blocks.find(block => block.id === 'rules').locked, true)

    const custom = blocks.map(block => ({
      id: block.id,
      enabled: block.id === 'soul' ? false : true,
      order: block.id === 'soul' ? 1 : (block.id === 'mood' ? 0 : block.order),
    }))
    const paths = Object.fromEntries(initial.paths.map(path => [path.id, path.blocks]))
    paths.chat = custom
    const saved = writeTaskComposition(world.config, 'chat', { paths }, {
      revision: initial.revision,
    })
    const savedBlocks = saved.paths[0].blocks
    assert.equal(savedBlocks.find(block => block.id === 'soul').enabled, false)
    assert.equal(savedBlocks.find(block => block.id === 'rules').enabled, true)
    assert.equal(savedBlocks[0].id, 'mood')

    assert.throws(() => writeTaskComposition(world.config, 'chat', { paths }, {
      revision: initial.revision,
    }), error => error.status === 409)

    const reset = resetTaskComposition(world.config, 'chat', { revision: saved.revision })
    assert.equal(reset.paths[0].blocks.find(block => block.id === 'soul').enabled, true)
    assert.deepEqual(reset.paths[0].blocks.map(block => block.id), blocks.map(block => block.id))
  } finally {
    world.cleanup()
  }
})

test('提示词组成 API：GET/PUT/reset 与非法路径', async () => {
  const world = makeWorld()
  try {
    const initial = await api(world, 'GET', '/tasks/review/prompt-layout')
    assert.equal(initial.paths.length, 7)
    const paths = Object.fromEntries(initial.paths.map(path => [path.id, path.blocks]))
    const saved = await api(world, 'PUT', '/tasks/review/prompt-layout', {
      revision: initial.revision,
      paths,
    })
    assert.equal(saved.revision, initial.revision)

    const reset = await api(world, 'POST', '/tasks/review/prompt-layout/reset', {
      revision: saved.revision,
    })
    assert.equal(reset.paths.length, 7)

    await assert.rejects(() => api(world, 'PUT', '/tasks/review/prompt-layout', {
      revision: reset.revision,
      paths: { bad: [] },
    }), error => error.status === 400)
  } finally {
    world.cleanup()
  }
})

test('常驻上下文按提示词组成选择/排序，锁定任务规则仍在', () => {
  const world = makeWorld()
  try {
    const home = world.home
    writeFileSync(join(home, 'SOUL.md'), '# 我的人格\n\n## 我在意的事\n- 真实\n')
    writeFileSync(join(home, 'self/ME.md'), '# 我对自己的理解\n- 慢一点\n')
    writeFileSync(join(home, 'RECENT-MEMORY.md'), '# 最近\n- 旧书\n')
    writeFileSync(join(home, '认识/USER.md'), '# 认识\n- 喜欢青绿色\n')
    const ctx = {
      agentPresets: { presetForSession: () => 'ta' },
      agents: { get: () => null },
    }
    const session = { id: 's-preview', header: { id: 's-preview', cwd: home } }
    const initial = readTaskComposition(world.config, 'chat')
    const blocks = initial.paths[0].blocks.map(block => ({
      id: block.id,
      enabled: block.id !== 'self' && block.id !== 'recent',
      order: block.id === 'mood' ? 0 : block.order,
    }))
    const paths = Object.fromEntries(initial.paths.map(path => [path.id, path.blocks]))
    paths.chat = blocks
    writeTaskComposition(world.config, 'chat', { paths }, { revision: initial.revision })
    const text = composeSessionContext(ctx, session, world.config)
    assert.doesNotMatch(text, /我对自己的理解/)
    assert.doesNotMatch(text, /最近\n- 旧书/)
    assert.match(text, /任务规则/)
  } finally {
    world.cleanup()
  }
})

test('辖区内部会话使用工作区提示词组成，而不是日常会话提示词组成', () => {
  const world = makeWorld()
  try {
    const home = world.home
    writeFileSync(join(home, 'SOUL.md'), '# 我的人格\n- 真实\n')
    writeFileSync(join(home, 'state/internal-sessions.json'), JSON.stringify({ 'sid-j': 'jurisdiction' }))
    const composition = readTaskComposition(world.config, 'workspace')
    const paths = Object.fromEntries(composition.paths.map(path => [path.id, path.blocks]))
    paths['workspace.context'] = paths['workspace.context'].map(block => (
      block.id === 'soul' ? { ...block, enabled: false } : block
    ))
    writeTaskComposition(world.config, 'workspace', { paths }, { revision: composition.revision })
    const ctx = { agentPresets: { presetForSession: () => 'ta' }, agents: { get: () => null } }
    const session = { id: 'sid-j', header: { id: 'sid-j', cwd: home } }
    const text = composeSessionContext(ctx, session, world.config)
    assert.doesNotMatch(text, /我的人格/)
    assert.match(text, /任务规则/)
  } finally {
    world.cleanup()
  }
})
