/**
 * 场景构建器：心跳、辖区查看、自由出门、主动消息、回顾触发的动作契约。
 *
 * 场景只回答“什么时候、必须调用什么、输出什么”；语气、称呼和要不要主动
 * 由 SOUL 决定。这些场景不开放给用户编辑，改动会影响触发与会话清理。
 */

import { composeOutingScene } from './outing/prompts.js'
import { readCompositionPath } from './tasks/composition.js'
import {
  HEARTBEAT_RULE, MAINTENANCE_TRIGGER_RULE, SAY_RULE_PREFIX,
} from './tasks/rules.js'

export const SCENE_CONTRACTS = {
  heartbeat: {
    kind: 'heartbeat',
    requiredTools: [],
    optionalTools: ['ta_say'],
    output: 'NO_REPLY | message',
  },
  jurisdiction: {
    kind: 'jurisdiction',
    requiredTools: ['ta_recent', 'ta_visit', 'ta_read_session', 'ta_outing_finish'],
    optionalTools: [],
    output: 'outing note',
  },
  outing: {
    kind: 'outing',
    requiredTools: ['ta_outing_search', 'ta_outing_read', 'ta_outing_finish'],
    optionalTools: [],
    output: 'outing note',
  },
  say: {
    kind: 'say',
    requiredTools: [],
    optionalTools: [],
    output: 'plain text message',
  },
  review: {
    kind: 'review',
    requiredTools: ['ta_maintenance_run'],
    optionalTools: [],
    output: 'one-line result',
  },
}

export function heartbeatScene() {
  return `这是 Ta 的心跳。${HEARTBEAT_RULE}`
}

export function jurisdictionScene(config) {
  return composeOutingScene(config, 'jurisdiction')
}

/**
 * 自由出门 scene。mode/source 已由宿主决定；候选只是起点，不是指令。
 */
export function outingScene(data = {}, config) {
  const scene = data.mode === 'deepen'
    ? 'deepen'
    : (data.source === 'given' && data.keyword ? 'given' : 'random')
  return composeOutingScene(config, scene, data)
}

export function sayScene(text) {
  return `这是你主动想对博士说的一句话。不要调用 ta_say。${SAY_RULE_PREFIX}\n${text}`
}

export function reviewScene() {
  return `[DSH-TA 回顾触发]\n${MAINTENANCE_TRIGGER_RULE}`
}

/** 日常会话的固定场景也从提示词组成读取，避免设置页出现“死配置”。 */
export function composeChatScene(config, mode, text = '', { pathOverrides = null } = {}) {
  const pathId = mode === 'heartbeat' ? 'chat.heartbeat' : (mode === 'say' ? 'chat.say' : '')
  if (!pathId) return ''
  const blocks = pathOverrides?.[pathId] ?? readCompositionPath(config, pathId) ?? []
  return blocks
    .filter(block => block.enabled)
    .map(block => {
      if (block.id !== 'scene') return ''
      return mode === 'heartbeat' ? heartbeatScene() : sayScene(text)
    })
    .filter(Boolean)
    .join('\n\n')
}

export function buildScene(kind, data = {}) {
  if (kind === 'heartbeat') return heartbeatScene(data)
  if (kind === 'jurisdiction') return jurisdictionScene(data)
  if (kind === 'outing') return outingScene(data)
  if (kind === 'say') return sayScene(data.text)
  if (kind === 'review') return reviewScene(data)
  throw new Error(`未知场景：${kind}`)
}
