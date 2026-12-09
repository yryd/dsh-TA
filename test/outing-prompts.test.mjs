import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import {
  composeOutingScene, listOutingPrompts, readOutingPrompt, readOutingPromptHistory, readOutingPromptPack,
  resetOutingPrompt, writeOutingPrompt,
} from '../src/host/outing/prompts.js'
import { jurisdictionScene } from '../src/host/scenes.js'

function makeWorld() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-outing-prompts-'))
  const home = join(root, 'home')
  ensureHome(home)
  const config = normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' })
  return { root, home, config, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('出门提示词包默认 5 个条目与固定契约', () => {
  const world = makeWorld()
  try {
    const list = listOutingPrompts(world.config)
    assert.equal(list.items.length, 5)
    assert.deepEqual(list.items.map(item => item.id), [
      'scene.deepen', 'scene.explore.given', 'scene.explore.random', 'scene.jurisdiction', 'record.guidance',
    ])
    for (const item of list.items) {
      assert.ok(item.contract.length > 0)
      assert.ok(item.previewTemplate.includes('{{editable}}'))
      assert.equal(item.isCustom, false)
    }
    const scene = composeOutingScene(world.config, 'given', { keyword: '城市菜市场' })
    assert.match(scene, /本次主题：城市菜市场/)
    assert.equal((scene.match(/城市菜市场/g) ?? []).length, 1)
    assert.doesNotMatch(scene, /ta_outing_start/)
    assert.doesNotMatch(scene, /调用工具获取关键词/)
    assert.match(scene, /ta_outing_finish/)
    assert.match(scene, /记录契约/)
  } finally {
    world.cleanup()
  }
})

test('保存覆盖后场景使用新文本，但固定契约仍保留', () => {
  const world = makeWorld()
  try {
    const current = readOutingPrompt(world.config, 'scene.jurisdiction')
    const saved = writeOutingPrompt(world.config, 'scene.jurisdiction', {
      text: '用更简短的方式看今天的工作；不要调用工具。',
      revision: current.revision,
    })
    assert.equal(saved.isCustom, true)
    const scene = jurisdictionScene(world.config)
    assert.match(scene, /用更简短的方式看今天的工作/)
    assert.match(scene, /ta_recent/)
    assert.doesNotMatch(scene, /ta_outing_start/)
    assert.match(scene, /ta_outing_finish/)
    assert.match(scene, /记录契约/)
    const pack = readOutingPromptPack(world.config)
    assert.ok(pack.overrides.includes('scene.jurisdiction'))
  } finally {
    world.cleanup()
  }
})

test('revision 冲突、恢复默认与历史版本', () => {
  const world = makeWorld()
  try {
    const current = readOutingPrompt(world.config, 'record.guidance')
    const saved = writeOutingPrompt(world.config, 'record.guidance', {
      text: '记录更短，只留关键材料。',
      revision: current.revision,
    })
    assert.throws(() => writeOutingPrompt(world.config, 'record.guidance', {
      text: '旧 revision 的修改',
      revision: current.revision,
    }), /已被其他会话修改/)

    const history = readOutingPromptHistory(world.config, 'record.guidance')
    assert.ok(history.items.some(item => item.text === '记录更短，只留关键材料。'))

    const reset = resetOutingPrompt(world.config, 'record.guidance')
    assert.equal(reset.isCustom, false)
    assert.equal(reset.text, current.defaultText)
    const after = readOutingPromptHistory(world.config, 'record.guidance')
    assert.ok(after.items.length >= 2)
  } finally {
    world.cleanup()
  }
})

test('未知条目 404，空文本被拒绝', () => {
  const world = makeWorld()
  try {
    assert.throws(() => readOutingPrompt(world.config, 'scene.unknown'), /没有这个出门提示词条目/)
    const current = readOutingPrompt(world.config, 'scene.deepen')
    assert.throws(() => writeOutingPrompt(world.config, 'scene.deepen', {
      text: '   ',
      revision: current.revision,
    }), /不能为空/)
  } finally {
    world.cleanup()
  }
})
