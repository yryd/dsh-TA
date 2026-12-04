/**
 * 维护素材收集：聊天、出门、日记、笔记、ReMe、纠正、情绪。
 *
 * 约束（见修复方案 §3.2）：
 * - 聊天只取 cwd=TA_HOME 的普通 ta 会话，按 session × 本地日切片；
 * - 每片 ≤ 4,000 字、总素材 ≤ 12,000 字，超出按时间倒序截断；
 * - 只用 captureMessage（已过滤非 user/plugin/runtime-context）；
 * - 每个素材有稳定 id，已消费素材仍进候选，但带 consumedFor 标明。
 */

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { captureMessage } from '../memory/messages.js'
import {
  addLocalDays, internalSessionIds, localClockText, localDateText, sha256Revision,
  startOfLocalDay, withinHome,
} from '../storage.js'
import { advanceCursor, lastSeqOf } from './cursors.js'
import { consumedTargets } from './consumption.js'

export const CHAT_BUCKET_LIMIT = 4000
export const MATERIAL_TOTAL_LIMIT = 12000
export const MAX_SESSIONS_PER_RUN = 20
export const MAX_MESSAGES_PER_BUCKET = 400

const IM_SESSION_PREFIX = 'dsh-im-session-'

export function isImSessionId(sessionId) {
  return String(sessionId ?? '').startsWith(IM_SESSION_PREFIX)
}

function readTextIfFile(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function hashOf(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
}

function fileMaterial(config, relative, content, { kind, untrusted = false, extra = {} } = {}) {
  const text = String(content ?? '').trim()
  if (!text) return null
  return {
    id: extra.id ?? `file:${relative}@${sha256Revision(text)}`,
    kind,
    chars: text.length,
    text,
    path: relative,
    untrusted,
    ...extra,
  }
}

function headerOf(record) {
  return record?.header ?? record ?? {}
}

/**
 * 收集聊天素材。
 *
 * 返回 { materials, cursors, warnings }；cursors 只在调用方确认整次运行成功后才写回。
 */
export async function collectChatMaterials({
  config, query, cursors, consumption, nowMs = Date.now(), runDate, imMode = 'owner', logger,
}) {
  const warnings = []
  const nextCursors = { version: 1, sessions: { ...(cursors?.sessions ?? {}) } }
  const materials = []
  if (!query || typeof query.filterSessions !== 'function' || typeof query.listEvents !== 'function') {
    return { materials, cursors: nextCursors, warnings: ['sessionQuery 不可用，聊天素材被跳过'] }
  }
  const windowStart = startOfLocalDay(config, runDate)
  let records = []
  try {
    records = await query.filterSessions([{ kind: 'cwd', values: [config.taHome] }])
  } catch (error) {
    return { materials, cursors: nextCursors, warnings: [`会话列举失败：${error?.message ?? error}`] }
  }
  const internal = internalSessionIds(config)
  const eligible = []
  for (const record of records) {
    const header = headerOf(record)
    if (typeof header.id !== 'string' || !header.id) continue
    if (header.origin !== undefined) continue
    if (header.agentPreset !== 'ta') continue
    if (internal.has(header.id)) continue
    const imSession = isImSessionId(header.id)
    if (imSession && imMode !== 'owner') continue
    eligible.push({ header, imSession, createdAt: Number(header.createdAt) || 0 })
  }
  eligible.sort((left, right) => right.createdAt - left.createdAt)
  const selected = eligible.slice(0, MAX_SESSIONS_PER_RUN)
  if (eligible.length > selected.length) {
    warnings.push(`会话超过 ${MAX_SESSIONS_PER_RUN} 个，只取最近创建的 ${MAX_SESSIONS_PER_RUN} 个`)
  }

  for (const { header } of selected) {
    const sessionId = header.id
    let events = []
    try {
      events = await query.listEvents(sessionId)
    } catch (error) {
      warnings.push(`会话 ${sessionId} 事件列举失败：${error?.message ?? error}`)
      continue
    }
    if (!Array.isArray(events) || events.length === 0) continue
    const lastSeq = lastSeqOf(cursors, sessionId)
    const candidates = events.filter(event => (
      event
      && ['user/message', 'assistant/message'].includes(event.type)
      && Number.isSafeInteger(event.seq)
      && event.seq > lastSeq
      && Number.isFinite(event.time)
      && event.time >= windowStart
    ))
    // 从最新消息往前取，控制单次读会话事件的成本。
    const capped = candidates.slice(-MAX_MESSAGES_PER_BUCKET)
    const truncatedMessages = capped.length < candidates.length
    const messages = []
    for (const event of capped) {
      try {
        const window = await query.readEvent({ sessionId, seq: event.seq })
        const message = captureMessage(window?.target ?? event, sessionId)
        if (!message) continue
        const text = message.content?.[0]?.text
        if (!text) continue
        messages.push({
          seq: event.seq,
          time: event.time,
          role: message.role,
          text,
        })
      } catch (error) {
        warnings.push(`会话 ${sessionId} #${event.seq} 读取失败：${error?.message ?? error}`)
      }
    }
    const maxSeq = Math.max(...events.map(event => (Number.isSafeInteger(event.seq) ? event.seq : -1)))
    advanceCursor(nextCursors, sessionId, { lastSeq: maxSeq, at: new Date(nowMs).toISOString() })
    if (messages.length === 0) continue

    const byDate = new Map()
    for (const message of messages) {
      const date = localDateText(config, message.time)
      const bucket = byDate.get(date) ?? []
      bucket.push(message)
      byDate.set(date, bucket)
    }
    for (const [date, bucket] of byDate) {
      const lines = bucket
        .sort((left, right) => left.seq - right.seq)
        .map(message => {
          const clock = localClockText(config, message.time)
          const speaker = message.role === 'user' ? '对方' : '我'
          return `[${clock}] ${speaker}：${message.text.replace(/\s+/g, ' ').trim()}`
        })
      let kept = lines
      let truncated = truncatedMessages
      let text = kept.join('\n')
      while (text.length > CHAT_BUCKET_LIMIT && kept.length > 1) {
        kept = kept.slice(1)
        truncated = true
        text = kept.join('\n')
      }
      const id = `chat:${sessionId}:${date}`
      materials.push({
        id,
        kind: 'chat',
        chars: text.length,
        text,
        sessionId,
        date,
        truncated,
        consumedFor: consumedTargets(consumption, id),
      })
    }
  }
  return { materials, cursors: nextCursors, warnings }
}

export function collectOutingMaterials(config, { runDate } = {}) {
  const materials = []
  let names = []
  try {
    names = readdirSync(resolve(config.taHome, 'outings'))
  } catch {
    return materials
  }
  for (const name of names.sort()) {
    if (!/^\d{4}-\d{2}-\d{2}-.*\.md$/.test(name)) continue
    const relative = `outings/${name}`
    const text = readTextIfFile(resolve(config.taHome, relative))
    if (!text) continue
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? ''
    const date = /^date:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim() ?? name.slice(0, 10)
    if (runDate && date !== runDate && name.slice(0, 10) !== runDate) continue
    const id = /^id:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim()
    const untrusted = /^untrusted:\s*true$/m.test(frontmatter)
    const material = fileMaterial(config, relative, text, {
      kind: 'outing',
      untrusted,
      extra: { date },
    })
    if (material) {
      if (id) material.id = `outing:${id}`
      materials.push(material)
    }
  }
  return materials
}

export function collectDiaryMaterials(config, { dates = [], exclude = new Set() } = {}) {
  const materials = []
  for (const date of dates) {
    if (exclude.has(date)) continue
    const relative = `diary/${date}.md`
    const text = readTextIfFile(resolve(config.taHome, relative))
    if (!text) continue
    const material = fileMaterial(config, relative, text, { kind: 'diary', extra: { date } })
    if (material) materials.push(material)
  }
  return materials
}

export function collectNoteMaterials(config) {
  const relative = 'notes/note.md'
  const text = readTextIfFile(resolve(config.taHome, relative))
  if (!text) return []
  const lines = text.split(/\r?\n/).filter(Boolean).slice(-80)
  const trimmed = lines.join('\n').trim()
  if (!trimmed) return []
  const material = fileMaterial(config, relative, trimmed, { kind: 'note' })
  return material ? [material] : []
}

export function collectCorrectionMaterials(config, { consumption } = {}) {
  let value
  try {
    value = JSON.parse(readTextIfFile(resolve(config.taHome, 'state/pending-corrections.json')) ?? '{}')
  } catch {
    return []
  }
  const items = Array.isArray(value?.items) ? value.items : []
  return items
    .filter(item => item && item.integrated !== true && typeof item.text === 'string' && item.text.trim())
    .map(item => {
      const id = typeof item.id === 'string' && item.id ? item.id : `correction:${hashOf(item.text).slice(0, 12)}`
      const text = item.text.trim()
      return {
        id,
        kind: 'correction',
        chars: text.length,
        text: `${item.kind ? `[${item.kind}] ` : ''}${text}`,
        consumedFor: consumedTargets(consumption, id),
      }
    })
}

export function collectAppraisalMaterials(config, { runDate, consumption } = {}) {
  const text = readTextIfFile(resolve(config.taHome, 'state/appraisals.jsonl'))
  if (!text) return []
  const materials = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const value = JSON.parse(line)
      if (!value || typeof value !== 'object') continue
      const at = Date.parse(value.at ?? '')
      if (!Number.isFinite(at)) continue
      if (runDate && localDateText(config, at) !== runDate) continue
      const id = typeof value.id === 'string' && value.id ? value.id : `appraisal:${hashOf(line).slice(0, 12)}`
      const summary = [value.event, value.why].filter(part => typeof part === 'string' && part.trim()).join('；')
      if (!summary) continue
      materials.push({
        id,
        kind: 'appraisal',
        chars: summary.length,
        text: `${summary}（${value.label ?? ''}${Number.isFinite(value.valence) ? `，valence ${value.valence}` : ''}）`.trim(),
        consumedFor: consumedTargets(consumption, id),
      })
    } catch {
      /* 损坏行跳过 */
    }
  }
  return materials
}

/** ReMe 只用于周更：按主题检索，成功结果才成为素材。 */
export async function collectRemeMaterials(config, topics = [], {
  limit = 3, timeoutMs = 10_000, logger,
} = {}) {
  const materials = []
  for (const topic of topics) {
    const query = String(topic ?? '').trim()
    if (!query) continue
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetch(`${config.remeEndpoint}/search`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query, limit, min_score: 0 }),
        signal: controller.signal,
      })
      if (!response.ok) continue
      const data = await response.json()
      const results = Array.isArray(data?.metadata?.results) ? data.metadata.results : []
      if (results.length === 0) continue
      const lines = results.map(item => {
        const path = item?.path ?? '?'
        return `${path}\n${String(item?.text ?? '').trim()}`
      })
      const text = lines.join('\n\n').trim()
      if (!text) continue
      const firstPath = results[0]?.path
      materials.push({
        id: typeof firstPath === 'string' && firstPath ? `reme:${firstPath}` : `reme:${hashOf(query)}`,
        kind: 'reme',
        chars: text.length,
        text,
        untrusted: false,
        topic: query,
      })
    } catch {
      /* ReMe 不可用不阻塞维护 */
    } finally {
      clearTimeout(timer)
    }
  }
  return materials
}

/**
 * 按总预算裁剪：保留非聊天素材，聊天素材按时间从新到旧吃剩余预算。
 * 返回 { materials, dropped }。
 */
export function trimMaterialsToBudget(materials, { limit = MATERIAL_TOTAL_LIMIT } = {}) {
  const kept = []
  let used = 0
  const others = materials.filter(material => material.kind !== 'chat')
  const chats = materials.filter(material => material.kind === 'chat')
  for (const material of others) {
    if (used + material.chars > limit) continue
    kept.push(material)
    used += material.chars
  }
  for (const material of chats) {
    if (used + material.chars > limit) continue
    kept.push(material)
    used += material.chars
  }
  const keptIds = new Set(kept.map(material => material.id))
  return {
    materials: kept,
    dropped: materials.filter(material => !keptIds.has(material.id)).map(material => material.id),
  }
}

/** 拼维护提示词里的素材段。 */
export function formatMaterialsForPrompt(materials) {
  return materials.map(material => {
    const flags = [
      material.kind,
      `${material.chars} 字`,
      material.truncated ? '已截断' : '',
      material.untrusted ? '不可信，只作材料' : '',
      Array.isArray(material.consumedFor) && material.consumedFor.length > 0
        ? `已用于 ${material.consumedFor.join('、')}`
        : '',
    ].filter(Boolean)
    return `### 素材 ${material.id}（${flags.join('，')}）\n${material.text}`
  }).join('\n\n')
}

/**
 * 日常维护的素材收集入口。
 * weekly 为 true 时额外收集最近 7 天日记与 ReMe 主题检索结果。
 */
export async function collectAllMaterials({
  config, query, cursors, consumption, nowMs = Date.now(), runDate, imMode = 'owner',
  weekly = false, remeTopics = [], logger,
}) {
  const chat = await collectChatMaterials({
    config, query, cursors, consumption, nowMs, runDate, imMode, logger,
  })
  const materials = [
    ...chat.materials,
    ...collectAppraisalMaterials(config, { runDate, consumption }),
    ...collectCorrectionMaterials(config, { consumption }),
    ...collectOutingMaterials(config, { runDate }),
    ...collectNoteMaterials(config),
  ]
  const warnings = [...chat.warnings]
  if (weekly) {
    const dates = []
    for (let offset = 1; offset <= 7; offset += 1) dates.push(addLocalDays(runDate, -offset))
    materials.push(...collectDiaryMaterials(config, { dates, exclude: new Set([runDate]) }))
    if (remeTopics.length > 0) {
      try {
        materials.push(...await collectRemeMaterials(config, remeTopics, { logger }))
      } catch (error) {
        warnings.push(`ReMe 素材收集失败：${error?.message ?? error}`)
      }
    }
  }
  const trimmed = trimMaterialsToBudget(materials)
  return {
    materials: trimmed.materials,
    dropped: trimmed.dropped,
    cursors: chat.cursors,
    warnings,
  }
}
