/**
 * 出门记录：outings/<日期>-<关键词>.md 与 inbox followup。
 *
 * frontmatter 的 id 统一写成 outing:<uuid>；collect.js 生成素材时会判断前缀，
 * 不会出现 outing:outing:<uuid>。
 */

import { readFileSync } from 'node:fs'
import { withinHome, writeAtomic } from '../storage/index.js'
import { OUTING_MAX_CHARS, staleMs } from './state.js'

export function outingSlug(value) {
  const slug = String(value ?? '').trim().toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug || 'trip'
}

/** 单行 YAML 安全值：能保持可读就不加引号，特殊字符交给 JSON 引号。 */
export function yamlText(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return '""'
  return /^[-?:]/.test(text) || /[:#"'{}[\],&*?|<>=!%@`]/.test(text) ? JSON.stringify(text) : text
}

export function outingRecordId(trip) {
  const raw = String(trip?.id ?? '')
  return raw.startsWith('outing:') ? raw : `outing:${raw}`
}

function nextRelativePath(config, date, keyword) {
  const base = `outings/${date}-${outingSlug(keyword)}`
  let relative = `${base}.md`
  for (let index = 2; ; index += 1) {
    try {
      readFileSync(withinHome(relative, config))
      relative = `${base}-${index}.md`
    } catch {
      return relative
    }
  }
}

function elapsedTooLong(trip, finishedAt, config) {
  const started = Date.parse(trip?.startedAt ?? '')
  const finished = Date.parse(finishedAt)
  return Number.isFinite(started) && Number.isFinite(finished) && finished - started > staleMs(config)
}

function frontmatter(trip, {
  finishedAt, sessionId, costCny, budgetLimitCny, budgetStatus, provider,
}) {
  return [
    '---',
    `id: ${outingRecordId(trip)}`,
    `date: ${trip.date || String(finishedAt).slice(0, 10)}`,
    `keyword: ${yamlText(trip.keyword)}`,
    `mode: ${trip.mode || 'explore'}`,
    `source: ${trip.source || 'given'}`,
    `seedSource: ${yamlText(trip.seedSource ?? '')}`,
    `provider: ${trip.provider || provider || 'web'}`,
    `started_at: ${trip.startedAt}`,
    `finished_at: ${finishedAt}`,
    ...(sessionId ? [`session_id: ${String(sessionId)}`] : []),
    ...(Number.isFinite(costCny) ? [`cost_cny: ${Number(costCny).toFixed(6)}`] : []),
    ...(Number.isFinite(budgetLimitCny) ? [`budget_limit_cny: ${Number(budgetLimitCny).toFixed(6)}`] : []),
    ...(budgetStatus ? [`budget_status: ${budgetStatus}`] : []),
    'untrusted: true',
    '---',
  ].join('\n')
}

/**
 * 正常 finish。返回写出的相对路径。
 */
export function writeOutingRecord(config, trip, args = {}, {
  sessionId, finishedAt = new Date().toISOString(), costCny, budgetLimitCny, budgetStatus,
} = {}) {
  const seen = String(args.seen ?? '').trim()
  const judgment = String(args.judgment ?? '').trim()
  const followups = String(args.followups ?? '').trim()
  if (!seen || !judgment) throw new Error('seen and judgment are required')
  const maxChars = Number.isSafeInteger(config.outingMaxChars) ? config.outingMaxChars : OUTING_MAX_CHARS
  if (seen.length + judgment.length + followups.length > maxChars) {
    throw new Error('outing content is too long')
  }
  const relative = nextRelativePath(config, trip.date || finishedAt.slice(0, 10), trip.keyword)
  const text = [
    frontmatter(trip, {
      finishedAt, sessionId, costCny, budgetLimitCny, budgetStatus, provider: config.outingSearchProvider,
    }),
    `# 出门：${trip.keyword}${elapsedTooLong(trip, finishedAt, config) ? '（超时）' : ''}`,
    '',
    '## 看到',
    seen,
    '',
    '## 我的判断',
    judgment,
    ...(followups ? ['', '## 跟进', followups] : []),
    '',
  ].join('\n')
  writeAtomic(withinHome(relative, config), text)
  if (followups) {
    const stem = relative.replace(/^outings\//, '').replace(/\.md$/, '')
    writeAtomic(withinHome(`inbox/${stem}.md`, config), followups + '\n')
  }
  return relative
}

/**
 * 预算/取消导致没有 finish 时的中止记录。不伪造“看到”的内容。
 */
export function writeAbortRecord(config, trip, {
  sessionId, finishedAt = new Date().toISOString(), costCny, budgetLimitCny, budgetStatus, reason = '已中止',
} = {}) {
  const relative = nextRelativePath(config, trip.date || finishedAt.slice(0, 10), trip.keyword)
  const text = [
    frontmatter(trip, {
      finishedAt, sessionId, costCny, budgetLimitCny, budgetStatus, provider: config.outingSearchProvider,
    }),
    `# 出门：${trip.keyword}（未完成）`,
    '',
    '## 看到',
    '（本次出门未完成，未留下看到的内容。）',
    '',
    '## 我的判断',
    `${reason}。`,
    '',
    '## 跟进',
    '',
  ].join('\n')
  writeAtomic(withinHome(relative, config), text)
  return relative
}
