import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SCENE_CONTRACTS,
  buildScene,
  composeChatScene,
  heartbeatScene,
  jurisdictionScene,
  reviewScene,
  sayScene,
} from '../src/host/scenes.js'
import { MAINTENANCE_PROMPT } from '../src/host/maintenance/schedule.js'

test('五类场景都有明确的动作契约与输出形态', () => {
  assert.deepEqual(Object.keys(SCENE_CONTRACTS).sort(), ['heartbeat', 'jurisdiction', 'outing', 'review', 'say'])
  assert.deepEqual(SCENE_CONTRACTS.heartbeat.optionalTools, ['ta_say'])
  assert.equal(SCENE_CONTRACTS.review.requiredTools[0], 'ta_maintenance_run')
  assert.equal(SCENE_CONTRACTS.jurisdiction.requiredTools.includes('ta_outing_finish'), true)
  assert.equal(SCENE_CONTRACTS.jurisdiction.requiredTools.includes('ta_outing_start'), false)
  assert.equal(SCENE_CONTRACTS.say.output, 'plain text message')
})

test('心跳场景保持既有文本与 NO_REPLY 契约', () => {
  const text = heartbeatScene()
  assert.match(text, /^这是 Ta 的心跳。/)
  assert.match(text, /NO_REPLY/)
  assert.match(text, /最多用 ta_say/)
  assert.equal(buildScene('heartbeat'), text)
})

test('辖区场景保持工具顺序，语气仍由 SOUL 提供', () => {
  const text = jurisdictionScene()
  const order = ['ta_recent', 'ta_visit', 'ta_read_session', 'ta_outing_finish']
  let previous = -1
  for (const tool of order) {
    const index = text.indexOf(tool)
    assert.ok(index > previous, `场景中的工具顺序错误：${tool}`)
    previous = index
  }
  assert.match(text, /带着自己的人格/)
  assert.doesNotMatch(text, /ta_outing_start/)
})

test('主动消息与回顾触发场景保持直接输出契约', () => {
  const say = sayScene('今天早点休息。')
  assert.match(say, /不要调用 ta_say/)
  assert.match(say, /直接输出这句要发给博士的文本/)
  assert.ok(say.endsWith('今天早点休息。'))
  assert.equal(buildScene('say', { text: '晚安' }), sayScene('晚安'))

  assert.equal(reviewScene(), MAINTENANCE_PROMPT)
  assert.match(reviewScene(), /^\[DSH-TA 回顾触发\]/)
  assert.match(reviewScene(), /只做一件事：调用 ta_maintenance_run/)
  assert.equal(buildScene('review'), MAINTENANCE_PROMPT)
})

test('未知场景直接报错，不静默返回空提示词', () => {
  assert.throws(() => buildScene('unknown'), /未知场景/)
})


test('心跳/主动消息场景从提示词组成读取，默认仍等于静态文案', () => {
  const config = { taHome: '' }
  assert.equal(composeChatScene(config, 'heartbeat'), heartbeatScene())
  assert.equal(composeChatScene(config, 'say', '想说的话'), sayScene('想说的话'))
})
