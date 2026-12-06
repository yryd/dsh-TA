/**
 * 场景构建器：心跳、辖区查看、自由出门、主动消息、回顾触发的动作契约。
 *
 * 场景只回答“什么时候、必须调用什么、输出什么”；语气、称呼和要不要主动
 * 由 SOUL 决定。这些场景不开放给用户编辑，改动会影响触发与会话清理。
 */

import { composeOutingScene } from './outing/prompts.js'
import { readCompositionPath } from './tasks/composition.js'

export const SCENE_CONTRACTS = {
  heartbeat: {
    kind: 'heartbeat',
    requiredTools: [],
    optionalTools: ['ta_say'],
    output: 'NO_REPLY | message',
  },
  jurisdiction: {
    kind: 'jurisdiction',
    requiredTools: ['ta_recent', 'ta_outing_start', 'ta_visit', 'ta_read_session', 'ta_outing_finish'],
    optionalTools: [],
    output: 'outing note',
  },
  outing: {
    kind: 'outing',
    requiredTools: ['ta_outing_start', 'ta_outing_search', 'ta_outing_read', 'ta_outing_finish'],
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
  return '这是 Ta 的心跳。先读 inbox/；如果不需要行动，输出 NO_REPLY；如果有需要，处理并最多用 ta_say 对博士说一句。不要汇报系统状态。'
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
  return `这是你主动想对博士说的一句话。不要调用 ta_say、不要调用任何工具，也不要解释；直接输出这句要发给博士的文本，im-connect 会负责投递：\n${text}`
}

export function reviewScene() {
  return [
    '[DSH-TA 回顾触发]',
    '只做一件事：调用 ta_maintenance_run 工具执行今天的回顾。',
    '不要使用其他工具，不要读写文件，不要创建子任务或会话。',
    '工具返回后，用一句话说明结果并结束本轮。',
  ].join('\n')
}

/** 日常会话的固定场景也从配方读取，避免设置页出现“死配置”。 */
export function composeChatScene(config, mode, text = '') {
  const pathId = mode === 'heartbeat' ? 'chat.heartbeat' : (mode === 'say' ? 'chat.say' : '')
  if (!pathId) return ''
  const blocks = readCompositionPath(config, pathId) ?? []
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
