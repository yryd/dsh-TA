import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { realPath } from '../storage/index.js'

export function readFeishuBindings(config) {
  let value
  try {
    value = JSON.parse(readFileSync(resolve(config.imConnectDir, 'sessions.json'), 'utf8'))
  } catch (cause) {
    throw new Error(`无法读取 im-connect 会话绑定：${cause instanceof Error ? cause.message : String(cause)}`)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('im-connect 会话绑定格式无效')
  }
  return Object.entries(value)
    .filter(([key, binding]) => key.includes(':dm:') && typeof binding?.sessionId === 'string')
    .map(([key, binding]) => ({ key, ...binding }))
}

export function findSayTarget(config, currentSessionId) {
  const bindings = readFeishuBindings(config)
  const current = bindings.find(binding => binding.sessionId === String(currentSessionId))
  if (current) return current
  return bindings
    .filter(binding => binding.channel?.startsWith('feishu_')
      && binding.agentPreset === 'ta'
      && realPath(binding.cwd) === realPath(config.taHome))
    .sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? '')))[0]
}
