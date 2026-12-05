import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { dispatch } from '../src/host/settings/routes.js'
import {
  REVIEW_PROMPT_HISTORY_LIMIT,
  REVIEW_PROMPT_MAX_CHARS,
  listReviewPrompts,
  readReviewPromptPack,
  readReviewPromptHistory,
  resetReviewPrompt,
  writeReviewPrompt,
} from '../src/host/maintenance/review-prompts.js'
import {
  DIARY_SYSTEM,
  EMOTION_SYSTEM,
  JUDGMENT_SYSTEM,
  JUDGMENT_SYSTEM_CONTRACT,
  TARGET_SPECS,
  WRITING_SYSTEM,
} from '../src/host/maintenance/prompts.js'

function makeWorld({ createHome = true, homePath } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-prompts-'))
  const taHome = homePath === undefined ? join(root, 'home') : homePath
  if (createHome && homePath === undefined) ensureHome(taHome)
  const config = normalizeConfig({ taHome, timezone: 'Asia/Shanghai' })
  const logger = { warn() {}, info() {}, error() {} }
  const host = {
    ctx: { get: () => undefined, inject() {}, effect() {}, fiber: { entry: {} }, logger },
    config,
    logger,
    lifecycle: { operation: null },
    queue: task => Promise.resolve().then(task),
  }
  return {
    root,
    taHome,
    config,
    host,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function itemOf(config, id) {
  return listReviewPrompts(config).items.find(item => item.id === id)
}

async function api(host, method, path, body) {
  return dispatch(host, { method, path, body })
}

test('注册表有 12 个条目，默认系统提示与 0.5 原文逐字一致', () => {
  const world = makeWorld()
  try {
    const list = listReviewPrompts(world.config)
    assert.equal(list.items.length, 12)
    assert.deepEqual(list.groups.map(group => group.id), ['system', 'target'])
    assert.equal(list.maxChars, REVIEW_PROMPT_MAX_CHARS)
    assert.equal(list.historyLimit, REVIEW_PROMPT_HISTORY_LIMIT)
    assert.equal(list.homeReady, true)

    const pack = readReviewPromptPack(world.config)
    assert.equal(pack.systems.judgment, JUDGMENT_SYSTEM)
    assert.equal(pack.systems.writing, WRITING_SYSTEM)
    assert.equal(pack.systems.emotion, EMOTION_SYSTEM)
    assert.equal(pack.systems.diary, DIARY_SYSTEM)
    assert.equal(pack.specs.recent.criteria, TARGET_SPECS.recent.criteria)
    assert.equal(pack.specs.recent.context, TARGET_SPECS.recent.context)
    assert.equal(pack.specs.self.criteria, TARGET_SPECS.self.criteria)
    assert.equal(pack.specs.user.context, TARGET_SPECS.user.context)
    assert.equal(pack.specs.diary.criteria, TARGET_SPECS.diary.criteria)
    assert.deepEqual(pack.overrides, [])
    assert.match(pack.revision, /^sha256:[0-9a-f]{64}$/)
  } finally {
    world.cleanup()
  }
})

test('保存系统提示：默认不存在覆盖文件，保存后生效且只读契约仍然追加', () => {
  const world = makeWorld()
  try {
    const before = itemOf(world.config, 'system.judgment')
    assert.equal(before.isCustom, false)
    const saved = writeReviewPrompt(world.config, 'system.judgment', {
      text: '先看这件事还热不热。',
      revision: before.revision,
    })
    assert.equal(saved.isCustom, true)
    assert.equal(saved.text, '先看这件事还热不热。')
    assert.notEqual(saved.revision, before.revision)
    assert.equal(existsSync(join(world.taHome, 'prompts/review/system.judgment.md')), true)

    const pack = readReviewPromptPack(world.config)
    assert.equal(pack.systems.judgment, `先看这件事还热不热。\n${JUDGMENT_SYSTEM_CONTRACT}`)
    assert.equal(pack.systems.judgment.includes('只输出 JSON'), true, '编辑不能移除 JSON 契约')
    assert.deepEqual(pack.overrides, ['system.judgment'])
  } finally {
    world.cleanup()
  }
})

test('覆盖目标规则：criteria/context 进入每次回顾的规格，文件结构不由编辑决定', () => {
  const world = makeWorld()
  try {
    const criteria = itemOf(world.config, 'target.recent.criteria')
    writeReviewPrompt(world.config, 'target.recent.criteria', {
      text: '- 只有明确的新事才更新。',
      revision: criteria.revision,
    })
    const context = itemOf(world.config, 'target.recent.context')
    writeReviewPrompt(world.config, 'target.recent.context', {
      text: '参考 SOUL 与今天素材；不写成档案。',
      revision: context.revision,
    })
    const pack = readReviewPromptPack(world.config)
    assert.equal(pack.specs.recent.criteria, '- 只有明确的新事才更新。')
    assert.equal(pack.specs.recent.context, '参考 SOUL 与今天素材；不写成档案。')
    assert.deepEqual(pack.specs.recent.headings, TARGET_SPECS.recent.headings)
    assert.equal(pack.specs.recent.cap, TARGET_SPECS.recent.cap)
    assert.deepEqual(pack.overrides.sort(), ['target.recent.context', 'target.recent.criteria'])
  } finally {
    world.cleanup()
  }
})

test('revision 冲突返回 409，恢复默认删除覆盖并保留历史', () => {
  const world = makeWorld()
  try {
    const before = itemOf(world.config, 'system.emotion')
    const saved = writeReviewPrompt(world.config, 'system.emotion', {
      text: '只在情绪明显变化时更新。',
      revision: before.revision,
    })

    assert.throws(
      () => writeReviewPrompt(world.config, 'system.emotion', {
        text: '旧版本再保存一次。',
        revision: before.revision,
      }),
      error => error.status === 409 && error.code === 'PROMPT_CONFLICT',
    )

    const reset = resetReviewPrompt(world.config, 'system.emotion')
    assert.equal(reset.isCustom, false)
    assert.equal(reset.text, before.defaultText)
    assert.equal(existsSync(join(world.taHome, 'prompts/review/system.emotion.md')), false)

    const history = readReviewPromptHistory(world.config, 'system.emotion')
    assert.equal(history.items.length, 2, '保存与恢复默认各留一个历史版本')
    assert.equal(history.items.some(record => record.text === '只在情绪明显变化时更新。'), true)
    assert.equal(history.items.every(record => record.revision === saved.revision
      || /^sha256:[0-9a-f]{64}$/.test(record.revision)), true)
  } finally {
    world.cleanup()
  }
})

test('历史最多保留 20 个版本，按时间倒序', () => {
  const world = makeWorld()
  try {
    for (let index = 0; index < 22; index += 1) {
      const current = itemOf(world.config, 'system.diary')
      writeReviewPrompt(world.config, 'system.diary', {
        text: `第 ${index} 版日记说明。`,
        revision: current.revision,
      })
    }
    const history = readReviewPromptHistory(world.config, 'system.diary')
    assert.equal(history.items.length, REVIEW_PROMPT_HISTORY_LIMIT)
    assert.equal(history.items[0].text, '第 21 版日记说明。')
    assert.equal(history.items.at(-1).text, '第 2 版日记说明。')
  } finally {
    world.cleanup()
  }
})

test('空文本、超长文本、未知 id、未初始化家都被拒绝', () => {
  const world = makeWorld()
  try {
    const item = itemOf(world.config, 'system.writing')
    assert.throws(() => writeReviewPrompt(world.config, 'system.writing', {
      text: '   ',
      revision: item.revision,
    }), error => error.status === 400 && error.code === 'PROMPT_INVALID')
    assert.throws(() => writeReviewPrompt(world.config, 'system.writing', {
      text: 'x'.repeat(REVIEW_PROMPT_MAX_CHARS + 1),
      revision: item.revision,
    }), error => error.status === 400 && error.code === 'PROMPT_TOO_LARGE')
    assert.throws(() => writeReviewPrompt(world.config, 'system.unknown', {
      text: 'x',
      revision: item.revision,
    }), error => error.status === 404 && error.code === 'PROMPT_NOT_FOUND')
  } finally {
    world.cleanup()
  }

  const missing = makeWorld({ createHome: false })
  try {
    const list = listReviewPrompts(missing.config)
    assert.equal(list.homeReady, false)
    assert.equal(list.items.length, 12)
    assert.throws(() => writeReviewPrompt(missing.config, 'system.judgment', {
      text: '写点什么',
      revision: list.items[0].revision,
    }), error => error.status === 400 && error.code === 'HOME_NOT_INITIALIZED')
  } finally {
    missing.cleanup()
  }
})

test('显式 prompt id 不能越界读取任意文件', async () => {
  const world = makeWorld()
  try {
    mkdirSync(join(world.taHome, 'prompts'), { recursive: true })
    writeFileSync(join(world.taHome, 'prompts/secret.md'), '不该被读到')
    for (const id of ['../secret', '..%2Fsecret', 'prompts/secret', '/etc/passwd']) {
      await assert.rejects(
        dispatch(world.host, { method: 'GET', path: `/prompts/review/${encodeURIComponent(id)}` }),
        error => error.status === 404 || error.status === 400,
      )
    }
  } finally {
    world.cleanup()
  }
})

test('设置 API：列表、读取、保存、冲突、历史与恢复默认', async () => {
  const world = makeWorld()
  try {
    const list = await api(world.host, 'GET', '/prompts/review')
    assert.equal(list.status, 200)
    assert.equal(list.payload.data.items.length, 12)

    const item = await api(world.host, 'GET', '/prompts/review/system.judgment')
    assert.equal(item.status, 200)
    assert.equal(item.payload.data.id, 'system.judgment')

    const saved = await api(world.host, 'PUT', '/prompts/review/system.judgment', {
      text: '判断时先看连续性。',
      revision: item.payload.data.revision,
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.payload.data.isCustom, true)

    await assert.rejects(
      api(world.host, 'PUT', '/prompts/review/system.judgment', {
        text: '用旧 revision 覆盖。',
        revision: item.payload.data.revision,
      }),
      error => error.status === 409 && error.code === 'PROMPT_CONFLICT',
    )

    const history = await api(world.host, 'GET', '/prompts/review/system.judgment/history')
    assert.equal(history.status, 200)
    assert.equal(history.payload.data.items.length, 1)

    const reset = await api(world.host, 'DELETE', '/prompts/review/system.judgment')
    assert.equal(reset.status, 200)
    assert.equal(reset.payload.data.isCustom, false)

    await assert.rejects(
      api(world.host, 'GET', '/prompts/review/system.nope'),
      error => error.status === 404 && error.code === 'PROMPT_NOT_FOUND',
    )

    await assert.rejects(
      api(world.host, 'PUT', '/prompts/review/system.judgment', {
        text: ' ',
        revision: reset.payload.data.revision,
      }),
      error => error.status === 400 && error.code === 'PROMPT_INVALID',
    )
  } finally {
    world.cleanup()
  }
})
