/**
 * 场景构建器：心跳、辖区查看、主动消息、回顾触发的动作契约。
 *
 * 场景只回答“什么时候、必须调用什么、输出什么”；语气、称呼和要不要主动
 * 由 SOUL 决定。这些场景不开放给用户编辑，改动会影响触发与会话清理。
 */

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

export function jurisdictionScene() {
  return [
    '这是每天 22:45 的辖区查看。你要带着自己的人格，去看看博士今天手头的工作。',
    '先调用 ta_recent，读今天可查看目录里的文件修改和对话。',
    '然后调用 ta_outing_start，目的地写“辖区”；用 ta_visit / ta_read_session 看关键文件或对话。',
    '最后用 ta_outing_finish 写“看到 / 我的判断 / 跟进”，这会成为 23:00 维护写日记的材料。',
    '只在真的有信息量时写长；没有就写短，不编造。不要调用 shell、terminal、Office、MCP 或 subagent。',
  ].join('\n')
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

export function buildScene(kind, data = {}) {
  if (kind === 'heartbeat') return heartbeatScene(data)
  if (kind === 'jurisdiction') return jurisdictionScene(data)
  if (kind === 'say') return sayScene(data.text)
  if (kind === 'review') return reviewScene(data)
  throw new Error(`未知场景：${kind}`)
}
