/**
 * 常驻上下文按任务配方拼装。
 *
 * 这里只负责“常驻 system 层”；回顾/日记输入和外出场景由各自的 composer 处理。
 * 默认配方与旧行为一致；锁定块由 composition 层保证不会被关掉。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTaSession } from '../gates.js'
import { capabilityText, coreFileText, addressText, isImSession, sessionIdOf } from '../identity.js'
import { imModeFor } from '../settings/im.js'
import { MEMORY_GUIDANCE, pendingCorrectionsLine } from '../prompts.js'
import { moodLine } from '../state/index.js'
import { readCompositionPath } from './composition.js'

function internalPurposes(config) {
  let path = 'state/internal-sessions.json'
  try {
    path = config.internalSessions || path
  } catch {
    /* use default */
  }
  try {
    const value = JSON.parse(readFileSync(resolve(config.taHome, path), 'utf8'))
    if (Array.isArray(value)) return {}
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

export function taskForSession(config, session) {
  const id = sessionIdOf(session)
  if (!id) return 'chat'
  const purpose = internalPurposes(config)[id]
  if (purpose === 'jurisdiction') return 'workspace'
  if (purpose === 'outing') return 'outing'
  return 'chat'
}

function contextPath(taskId) {
  if (taskId === 'workspace') return 'workspace.context'
  if (taskId === 'outing') return 'outing.context'
  return 'chat'
}

function renderBlock(id, ctx, session, config) {
  if (id === 'soul' || id === 'self' || id === 'recent' || id === 'user') {
    return coreFileText(config, id)
  }
  if (id === 'address') return addressText(config)
  if (id === 'capability') return capabilityText(ctx, session, config)
  if (id === 'memory') return MEMORY_GUIDANCE
  if (id === 'corrections') return pendingCorrectionsLine(config).trim()
  if (id === 'mood') return moodLine(config)
  // tools 不是 system 文本；工具由 DSH 工具注册表单独提供。
  return ''
}

export function composeSessionSections(ctx, session, config, { taskId } = {}) {
  if (!isTaSession(ctx, session, config)) return []
  const resolvedTask = taskId || taskForSession(config, session)
  const blocks = readCompositionPath(config, contextPath(resolvedTask)) ?? []
  const reduced = isImSession(config, session) && imModeFor(config) === 'reduced'
  const allowedReduced = new Set(['soul', 'capability', 'memory', 'corrections', 'mood'])
  return blocks
    .filter(block => block.enabled)
    .filter(block => !reduced || allowedReduced.has(block.id))
    .map(block => ({
      id: block.id,
      title: block.title,
      role: block.role,
      text: renderBlock(block.id, ctx, session, config),
    }))
    .filter(block => block.text)
}

export function composeSessionContext(ctx, session, config) {
  return composeSessionSections(ctx, session, config)
    .map(block => block.text)
    .join('\n\n')
}

