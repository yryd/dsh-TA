import { randomUUID } from 'node:crypto'
import { findSayTarget } from './bindings.js'
import { composeChatScene } from '../scenes.js'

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
          text: composeChatScene(config, 'say', text),
    }],
    source: { kind: 'ta-say', form: 'notice', summary: '主动对Ta说一句' },
  })
  return `已交给飞书会话 ${target.sessionId}`
}
