import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

    // pending correction 是未整合待办，不因时间窗滑出。
    const oldCorrection = material('correction', '2026-01-01')
    const withCorrection = selectTaskMaterials(world.config, 'review.recent', [oldCorrection], { runDate: '2026-12-06' })
    assert.equal(withCorrection.length, 1)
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

test('任务预览：回顾显示判断/写作两阶段，样例不冒充实际', async () => {
  const world = makeWorld()
  try {
    const review = await api(world, 'POST', '/tasks/review/preview', { mode: 'sample' })
    assert.equal(review.mode, 'sample')
    assert.deepEqual(review.stages.map(stage => stage.id), ['emotion', 'recent', 'self', 'user'])
    const recent = review.stages.find(stage => stage.id === 'recent')
    assert.deepEqual(recent.sections.map(item => item.role), ['system', 'input', 'system', 'input'])
    assert.match(recent.sections[0].text, /JSON/)
    assert.ok(review.stats.chars > 0)

    const chat = await api(world, 'GET', '/tasks/chat/preview')
    assert.deepEqual(chat.stages.map(stage => stage.id), ['heartbeat', 'say'])
    assert.ok(chat.sections.some(item => item.id === 'soul'))

    for (const id of ['diary', 'workspace', 'outing']) {
      const preview = await api(world, 'GET', `/tasks/${id}/preview`)
      assert.equal(preview.taskId, id)
      assert.ok(preview.stages.length > 0)
    }
    await assert.rejects(() => api(world, 'GET', '/tasks/nope/preview'), error => error.status === 404)
  } finally {
    world.cleanup()
  }
})

test('任务配方：默认块、锁定块、顺序覆盖与恢复默认', () => {
  const world = makeWorld()
  try {
    const initial = readTaskComposition(world.config, 'chat')
    assert.deepEqual(initial.paths.map(path => path.id), ['chat', 'chat.heartbeat', 'chat.say'])
    const blocks = initial.paths[0].blocks
    assert.deepEqual(blocks.map(block => block.id), [
      'soul', 'self', 'recent', 'user', 'address', 'capability', 'memory', 'corrections', 'mood', 'tools',
    ])
    assert.equal(blocks.find(block => block.id === 'capability').locked, true)
    assert.equal(blocks.find(block => block.id === 'tools').locked, true)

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
    assert.equal(savedBlocks.find(block => block.id === 'capability').enabled, true)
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

test('任务配方 API：GET/PUT/reset 与非法路径', async () => {
  const world = makeWorld()
  try {
    const initial = await api(world, 'GET', '/tasks/review/composition')
    assert.equal(initial.paths.length, 7)
    const paths = Object.fromEntries(initial.paths.map(path => [path.id, path.blocks]))
    const saved = await api(world, 'PUT', '/tasks/review/composition', {
      revision: initial.revision,
      paths,
    })
    assert.equal(saved.revision, initial.revision)

    const reset = await api(world, 'POST', '/tasks/review/composition/reset', {
      revision: saved.revision,
    })
    assert.equal(reset.paths.length, 7)

    await assert.rejects(() => api(world, 'PUT', '/tasks/review/composition', {
      revision: reset.revision,
      paths: { bad: [] },
    }), error => error.status === 400)
  } finally {
    world.cleanup()
  }
})

test('常驻上下文按任务配方选择/排序，锁定能力仍在', () => {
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
    assert.match(text, /能力边界/)
  } finally {
    world.cleanup()
  }
})

test('辖区内部会话使用工作区任务配方，而不是日常会话配方', () => {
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
    assert.match(text, /能力边界/)
  } finally {
    world.cleanup()
  }
})
