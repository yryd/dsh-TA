import { randomUUID } from 'node:crypto'
import { findSayTarget } from './bindings.js'

export async function sayToFeishu(ctx, config, currentSessionId, text) {
  const target = findSayTarget(config, currentSessionId)
  if (!target) throw new Error('没有可用的飞书私聊绑定')
  const controller = ctx.get('sessionController')
  if (!controller?.resolveAgent) throw new Error('会话控制器不可用')
  const resolved = await controller.resolveAgent(target.sessionId)
  const agent = resolved?.agent
  if (!agent) throw new Error('飞书会话当前不可用')
  if (agent.status === 'running') return '目标会话正在运行，已跳过'
  await agent.followup({
    id: randomUUID(),
    role: 'user',
    content: [{
      type: 'text',
      text: `这是你主动想对博士说的一句话。不要调用 ta_say、不要调用任何工具，也不要解释；直接输出这句要发给博士的文本，im-connect 会负责投递：\n${text}`,
    }],
    source: { kind: 'ta-say', form: 'notice', summary: '主动对Ta说一句' },
  })
  return `已交给飞书会话 ${target.sessionId}`
}

