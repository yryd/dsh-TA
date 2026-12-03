import { REVIEW_PROMPT, REVIEW_TITLE } from '../prompts.js'
import { realPath } from '../storage.js'

function targetHome(entry) {
  const target = entry?.target
  if (target?.kind === 'new_once' || target?.kind === 'new') {
    return typeof target.create?.cwd === 'string' ? target.create.cwd : undefined
  }
  return undefined
}

/**
 * 只把 new_once / new 目标的任务当作回顾任务候选；没有 target 的老任务
 * 仍然允许按标题保守匹配（下面还会要求“全库唯一同名”）。
 * 明确指向已有 Session 的同名任务不是 Ta 的回顾任务，永远不碰。
 */
function isReviewTarget(entry) {
  const target = entry?.target
  if (target === undefined || target === null) return true
  return target.kind === 'new_once' || target.kind === 'new'
}

async function readCatalog(schedule) {
  if (typeof schedule?.catalog === 'function') {
    const entries = await schedule.catalog()
    return Array.isArray(entries) ? entries : []
  }
  if (typeof schedule?.list === 'function') {
    const page = await schedule.list({ active: true })
    return Array.isArray(page?.items) ? page.items : []
  }
  return undefined
}

function sameHome(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  return realPath(left) === realPath(right)
}

/**
 * Remove only the review tasks that provably belong to one home. A title-only
 * match is accepted only when exactly one review task lacks target metadata,
 * so a user-created task can never be swept away by accident.
 */
export async function removeReviewSchedule(ctx, home, logger) {
  const schedule = ctx?.get?.('schedule')
  const empty = { removed: 0, skipped: 0, warnings: [] }
  if (!schedule?.edit || !schedule?.catalog && !schedule?.list) {
    return { ...empty, warnings: ['日程服务不可用，旧回顾任务没有自动清理'] }
  }
  let entries
  try {
    entries = await readCatalog(schedule)
  } catch (cause) {
    return { ...empty, warnings: [`读取日程失败：${cause instanceof Error ? cause.message : String(cause)}`] }
  }
  if (!entries) return { ...empty, warnings: ['日程服务没有可读列表，旧回顾任务没有自动清理'] }

  const titled = entries.filter(entry => entry?.title === REVIEW_TITLE)
  const review = titled.filter(isReviewTarget)
  if (review.length === 0) return empty
  const withCwd = review.filter(entry => typeof targetHome(entry) === 'string')
  const withoutCwd = review.filter(entry => typeof targetHome(entry) !== 'string')
  const matched = withCwd.filter(entry => sameHome(targetHome(entry), home))
  const warnings = []
  if (withoutCwd.length === 1 && withCwd.length === 0 && titled.length === 1) {
    matched.push(withoutCwd[0])
    warnings.push('回顾任务缺少目标目录，只能按标题保守匹配')
  } else if (withoutCwd.length > 0) {
    warnings.push(`有 ${withoutCwd.length} 个回顾任务缺少目标目录，已跳过以免误删`)
  }

  let removed = 0
  let skipped = 0
  for (const entry of new Set(matched)) {
    if (!entry.id) {
      skipped += 1
      continue
    }
    try {
      const result = await schedule.edit({ id: entry.id, action: 'delete' })
      // edit 删除成功固定返回 { id, deleted: true }；未找到等拒绝也会带 id，
      // 所以必须只看 deleted 字段，不能按 id 相等来判断。
      const deleted = result?.deleted === true
      if (deleted) {
        removed += 1
        logger?.info?.(`[dsh-ta] removed review schedule ${entry.id} for ${home}`)
      } else {
        skipped += 1
        warnings.push(`回顾任务 ${entry.id} 未删除（${result?.code ?? 'unknown'}）`)
      }
    } catch (cause) {
      skipped += 1
      warnings.push(`回顾任务 ${entry.id} 删除失败：${cause instanceof Error ? cause.message : String(cause)}`)
    }
  }
  return { removed, skipped, warnings }
}

function rruleForTomorrow(config) {
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000)
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(tomorrow).replaceAll('-', '')
  return `DTSTART;TZID=${config.timezone}:${date}T230000\nRRULE:FREQ=DAILY`
}

/** Ensure exactly one nightly review task for the configured home. */
export async function ensureReviewSchedule(ctx, config) {
  const schedule = ctx?.get?.('schedule')
  if (!schedule?.create) return { created: false, existing: false, warnings: [] }
  let entries
  try {
    entries = await readCatalog(schedule)
  } catch {
    entries = undefined
  }
  if (Array.isArray(entries)) {
    const existing = entries.some(entry => entry?.title === REVIEW_TITLE
      && entry?.status !== 'ended'
      && sameHome(targetHome(entry), config.taHome))
    if (existing) return { created: false, existing: true, warnings: [] }
  }
  try {
    await schedule.create({
      title: REVIEW_TITLE,
      prompt: REVIEW_PROMPT,
      timing: { kind: 'rrule', rrule: rruleForTomorrow(config) },
      target: {
        kind: 'new_once',
        create: { cwd: config.taHome, agentPreset: 'ta-review' },
      },
    })
    return { created: true, existing: false, warnings: [] }
  } catch (cause) {
    return {
      created: false,
      existing: false,
      warnings: [`创建回顾任务失败：${cause instanceof Error ? cause.message : String(cause)}`],
    }
  }
}

export async function reconcileReviewSchedule(ctx, config, previousHome, logger) {
  const warnings = []
  if (previousHome && !sameHome(previousHome, config.taHome)) {
    const removed = await removeReviewSchedule(ctx, previousHome, logger)
    warnings.push(...removed.warnings)
  }
  const ensured = await ensureReviewSchedule(ctx, config)
  warnings.push(...(ensured.warnings ?? []))
  return { ...ensured, warnings }
}
