/**
 * 官方 Schedule 任务：每天到点新建一个空会话，只调用 ta_maintenance_run。
 * 这是维护的唯一调度入口；任务不存在或 schedule 服务不可用时由插件内定时器兜底。
 */
export const MAINTENANCE_TASK_TITLE = 'TA 回顾'
export const LEGACY_MAINTENANCE_TASK_TITLE = 'TA 维护'
export const LEGACY_REVIEW_TASK_TITLE = 'Ta 夜间回顾'
export const MAINTENANCE_PROMPT = [
  '[DSH-TA 回顾触发]',
  '只做一件事：调用 ta_maintenance_run 工具执行今天的回顾。',
  '不要使用其他工具，不要读写文件，不要创建子任务或会话。',
  '工具返回后，用一句话说明结果并结束本轮。',
].join('\n')

export function desiredTiming(config) {
  const time = typeof config?.maintenanceTime === 'string' ? config.maintenanceTime : '23:00'
  return {
    kind: 'daily',
    daily: { time: `${time}:00`, time_zone: config?.timezone || 'UTC' },
  }
}

export function desiredTarget(config) {
  return {
    kind: 'new',
    create: { cwd: config.taHome, agentPreset: 'ta-maintenance' },
  }
}

function scheduleOf(ctx) {
  try {
    const schedule = ctx.get?.('schedule')
    return schedule?.catalog && schedule?.create ? schedule : null
  } catch {
    return null
  }
}

async function deleteByTitle(schedule, title) {
  let entries = []
  try {
    entries = await schedule.catalog()
  } catch {
    return 0
  }
  let removed = 0
  for (const entry of entries) {
    if (entry?.title !== title) continue
    try {
      await schedule.edit({ id: entry.id, action: 'delete' })
      removed += 1
    } catch {
      /* 下一次 ensure 再试 */
    }
  }
  return removed
}

async function dedupeMaintenanceTasks(schedule) {
  let entries = []
  try {
    entries = await schedule.catalog()
  } catch {
    return 0
  }
  const matches = entries
    .filter(entry => entry?.title === MAINTENANCE_TASK_TITLE)
    .sort((left, right) => String(left.id).localeCompare(String(right.id)))
  let removed = 0
  for (const extra of matches.slice(1)) {
    try {
      await schedule.edit({ id: extra.id, action: 'delete' })
      removed += 1
    } catch {
      /* 下次载入再试 */
    }
  }
  return removed
}

/** 并发 HMR/双实例可能各建一个任务；短暂等待后收敛为一个。 */
async function settleMaintenanceTasks(schedule) {
  await new Promise(resolvePromise => setTimeout(resolvePromise, 400))
  return dedupeMaintenanceTasks(schedule)
}

export async function removeMaintenanceSchedule(ctx) {
  const schedule = scheduleOf(ctx)
  if (!schedule) return { removed: 0 }
  const current = await deleteByTitle(schedule, MAINTENANCE_TASK_TITLE)
  const legacy = await deleteByTitle(schedule, LEGACY_MAINTENANCE_TASK_TITLE)
  return { removed: current + legacy }
}

/**
 * 确保恰好一个维护任务；时间/目标/提示改变时更新，维护关闭时删除。
 * @returns {Promise<{active:boolean,id?:string,created?:boolean,updated?:boolean,reason?:string}>}
 */
export async function ensureMaintenanceSchedule(ctx, config) {
  const schedule = scheduleOf(ctx)
  if (!schedule) return { active: false, reason: 'schedule-unavailable' }

  // 旧 v0.3 回顾任务与旧“TA 维护”标题顺手清掉，避免继续出现。
  await deleteByTitle(schedule, LEGACY_REVIEW_TASK_TITLE)
  await deleteByTitle(schedule, LEGACY_MAINTENANCE_TASK_TITLE)

  if (config?.maintenanceEnabled !== true) {
    const removed = await deleteByTitle(schedule, MAINTENANCE_TASK_TITLE)
    if (removed === 0) {
      // 删除失败时至少暂停，避免禁用后仍每天新建空会话。
      try {
        const entries = await schedule.catalog()
        for (const entry of entries) {
          if (entry?.title === MAINTENANCE_TASK_TITLE) {
            await schedule.edit({ id: entry.id, action: 'update', patch: { active: false } })
          }
        }
      } catch {
        /* best effort */
      }
    }
    return { active: false, reason: 'disabled' }
  }

  let entries = []
  try {
    entries = await schedule.catalog()
  } catch {
    entries = []
  }
  await dedupeMaintenanceTasks(schedule)
  entries = await schedule.catalog().catch(() => [])
  const matches = entries.filter(entry => entry?.title === MAINTENANCE_TASK_TITLE)
  const existing = matches[0]
  const timing = desiredTiming(config)
  const target = desiredTarget(config)

  if (existing) {
    if (existing.status === 'ended') {
      // ended 任务不能续期；删掉重建。
      try { await schedule.edit({ id: existing.id, action: 'delete' }) } catch { /* recreate below */ }
    } else {
      try {
        await schedule.edit({
          id: existing.id,
          action: 'update',
          patch: { title: MAINTENANCE_TASK_TITLE, prompt: MAINTENANCE_PROMPT, timing, target, active: true },
        })
        await settleMaintenanceTasks(schedule)
        return { active: true, id: existing.id, updated: true }
      } catch (updateError) {
        try {
          await schedule.edit({ id: existing.id, action: 'delete' })
        } catch {
          // 删不掉旧任务时绝不再建一个，避免同一维护跑两次。
          return {
            active: false,
            reason: updateError instanceof Error ? updateError.message : String(updateError),
          }
        }
      }
    }
  }

  try {
    const created = await schedule.create({
      title: MAINTENANCE_TASK_TITLE,
      prompt: MAINTENANCE_PROMPT,
      timing,
      target,
    })
    await settleMaintenanceTasks(schedule)
    return { active: true, id: created?.id, created: true }
  } catch (error) {
    return { active: false, reason: error instanceof Error ? error.message : String(error) }
  }
}
