/**
 * TA 生命周期：初始化、转生、销毁。
 *
 * 三个入口都从 host 读取运行时依赖，并统一放进同一个串行队列里执行：
 *   host = { ctx, config, runtime, lifecycle, queue, logger, configEditor }
 *
 * lifecycle 是可变对象 { operation: null | 'reincarnating' | 'destroying' }，
 * 供状态接口展示“正在转生/销毁”。所有写操作串行，失败不能把后续操作卡死。
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SettingsError, badRequest, conflict } from './errors.js'
import {
  assertDestroyableHome, ensureHome, isTaHome, physicalPath, validateHomePath,
  validateNewHome,
} from './home.js'
import { reconcileReviewSchedule, removeReviewSchedule } from './schedule.js'
import { resetRemeWorkspace } from './reme-maintenance.js'

const PERSONA_FILES = ['SOUL.md', 'USER.md']
const QUIESCE_TIMEOUT_MS = 10_000

/**
 * 创建串行队列。fn 抛错只影响本次调用，后续任务照常执行。
 * 用 AsyncLocalStorage 识别“已在队列任务内部”的调用：直接执行而不是排到队尾，
 * 避免路由层和生命周期层同时套队列时死锁。
 */
export function createLifecycleQueue() {
  const inside = new AsyncLocalStorage()
  let tail = Promise.resolve()

  const enqueue = fn => {
    if (typeof fn !== 'function') return Promise.reject(new TypeError('queue 需要一个函数'))
    if (inside.getStore() === enqueue) return Promise.resolve().then(fn)
    const run = tail.then(() => inside.run(enqueue, fn))
    tail = run.then(() => undefined, () => undefined)
    return run
  }
  return enqueue
}

/** host 没有显式 queue 时，按 host 维度兜底一个，保证同一 host 的写操作仍串行。 */
const fallbackQueues = new WeakMap()

function queueFor(host) {
  if (typeof host?.queue === 'function') return host.queue
  if (host && (typeof host === 'object' || typeof host === 'function')) {
    let queue = fallbackQueues.get(host)
    if (!queue) {
      queue = createLifecycleQueue()
      fallbackQueues.set(host, queue)
    }
    return queue
  }
  return createLifecycleQueue()
}

function runQueued(host, fn) {
  return queueFor(host)(fn)
}

function lifecycleOf(host) {
  if (host?.lifecycle && typeof host.lifecycle === 'object') return host.lifecycle
  const created = { operation: null }
  if (host && typeof host === 'object') host.lifecycle = created
  return created
}

function loggerOf(host) {
  return host?.logger
}

function describe(cause) {
  return cause instanceof Error ? cause.message : String(cause ?? '未知错误')
}

function warn(host, message) {
  try {
    loggerOf(host)?.warn?.(`[dsh-ta] ${message}`)
  } catch {
    /* 日志失败不能影响生命周期 */
  }
}

function info(host, message) {
  try {
    loggerOf(host)?.info?.(`[dsh-ta] ${message}`)
  } catch {
    /* 日志失败不能影响生命周期 */
  }
}

/** 路径比较以 realpath 后结果为准；用于判断“是不是同一个家”。 */
function samePath(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  if (!left || !right) return false
  return physicalPath(left) === physicalPath(right)
}

/** 与状态接口保持一致：家目录存在，且 SOUL.md、USER.md 去空白后都非空。 */
function hasPersona(home) {
  for (const name of PERSONA_FILES) {
    try {
      const file = join(home, name)
      if (!statSync(file).isFile()) return false
      if (readFileSync(file, 'utf8').trim() === '') return false
    } catch {
      return false
    }
  }
  return true
}

/**
 * 已初始化 = 目录存在，并且带有有效 .ta-home 标记，或者已经有人设文件。
 * 后者用于 0.3.0 之前创建、缺少标记的老家：必须被认成“已有 TA”，不能被当成空目录。
 */
function isInitializedHome(home) {
  if (typeof home !== 'string' || !home) return false
  try {
    if (!statSync(home).isDirectory()) return false
  } catch {
    return false
  }
  return isTaHome(home) || hasPersona(home)
}

function configEditorOf(host) {
  if (typeof host?.configEditor?.edit === 'function') return host.configEditor
  const editor = host?.ctx?.get?.('configEditor')
  return typeof editor?.edit === 'function' ? editor : undefined
}

function requireConfigEditor(host) {
  const editor = configEditorOf(host)
  if (!editor) {
    throw new SettingsError(500, 'CONFIG_EDITOR_UNAVAILABLE', '无法写入配置：配置编辑器不可用')
  }
  return editor
}

/** 把 taHome 写进 profile 配置；写入完成后 volatile getter 会看到新值。 */
async function editTaHome(host, home) {
  const editor = requireConfigEditor(host)
  const entry = host?.ctx?.fiber?.entry
  if (!entry) {
    throw new SettingsError(500, 'CONFIG_EDITOR_UNAVAILABLE', '无法写入配置：找不到插件配置项')
  }
  await editor.edit(entry, current => ({ ...current, taHome: home }))
}

function stopRuntime(host) {
  const runtime = host?.runtime
  if (runtime && typeof runtime.stop === 'function') runtime.stop()
}

function startRuntime(host) {
  const runtime = host?.runtime
  if (runtime && typeof runtime.start === 'function') return runtime.start()
  return undefined
}

function rebindRuntime(host) {
  const runtime = host?.runtime
  if (runtime && typeof runtime.rebind === 'function') return runtime.rebind()
  stopRuntime(host)
  return startRuntime(host)
}

/** 销毁前尽力停止/等待运行中的 TA 会话；超时只记录 warning。 */
async function quiesceHomeSessions(host, home) {
  let agents
  try {
    agents = host?.ctx?.agents?.list?.()
  } catch {
    agents = undefined
  }
  if (!Array.isArray(agents) || agents.length === 0) return
  const waits = []
  for (const agent of agents) {
    const cwd = agent?.session?.header?.cwd
    if (typeof cwd !== 'string' || !samePath(cwd, home)) continue
    try {
      agent.cancel?.({ kind: 'hook', reason: 'ta-destroy' })
    } catch {
      /* 取消失败仍尽量等待 */
    }
    try {
      const idle = agent.whenIdle?.()
      if (idle && typeof idle.then === 'function') waits.push(Promise.resolve(idle).catch(() => {}))
    } catch {
      /* whenIdle 不可用时继续 */
    }
  }
  if (waits.length === 0) return
  await Promise.race([
    Promise.all(waits),
    new Promise(resolvePromise => setTimeout(resolvePromise, QUIESCE_TIMEOUT_MS)),
  ])
}

function busyError() {
  return conflict('LIFECYCLE_BUSY', 'TA 正在转生或销毁中，请稍候再试')
}

function assertLifecycleIdle(host) {
  if (lifecycleOf(host).operation) throw busyError()
}

/**
 * 回顾任务同步：用户关掉 reviewScheduleEnabled 时不创建新任务；
 * 换家时旧家的回顾任务仍然要清掉。
 */
async function syncReviewSchedule(host, previousHome) {
  const { ctx, config } = host
  if (config?.reviewScheduleEnabled === false) {
    const warnings = []
    if (previousHome && !samePath(previousHome, config.taHome)) {
      const removed = await removeReviewSchedule(ctx, previousHome, loggerOf(host))
      warnings.push(...(removed.warnings ?? []))
    }
    return { created: false, existing: false, disabled: true, warnings }
  }
  return reconcileReviewSchedule(ctx, config, previousHome, loggerOf(host))
}

function ensureResult(path, ensured) {
  return {
    initialized: true,
    home: path,
    created: ensured.created,
    adopted: ensured.adopted,
    marked: ensured.marked,
    repairedMarker: ensured.repairedMarker === true,
    createdDirs: ensured.createdDirs,
    createdFiles: ensured.createdFiles,
  }
}

/**
 * 初始化 TA 的家。
 *
 * - 未初始化：校验路径 → 建家 → （路径和配置不同时）写 taHome → rebind → 同步回顾任务。
 * - 已初始化且路径就是当前家：只补缺失的标记/模板，已有文件不覆盖；runtime 没跑就启动。
 * - 已初始化但换了路径：拒绝，换家必须走转生。
 */
export async function initializeHome(host, input) {
  assertLifecycleIdle(host)
  return runQueued(host, async () => {
    const config = host?.config ?? {}
    const currentHome = config.taHome
    const initialized = isInitializedHome(currentHome)
    const requested = validateHomePath(input?.path)

    if (initialized) {
      if (!samePath(requested.path, currentHome)) {
        throw badRequest('ALREADY_INITIALIZED', 'TA 已经有了家，改变家请使用转生')
      }
      // 老用户补标记、补目录；ensureHome 只创建缺失项，绝不覆盖 SOUL.md / USER.md。
      const ensured = ensureHome(currentHome)
      const runtime = host?.runtime
      if (runtime && typeof runtime.start === 'function' && runtime.running !== true) runtime.start()
      info(host, `TA 的家已存在，补齐标记/模板：${ensured.path}`)
      return {
        ...ensureResult(ensured.path, ensured),
        configChanged: false,
        warnings: [],
      }
    }

    let existingEntries = []
    try {
      existingEntries = readdirSync(requested.path)
    } catch {
      existingEntries = []
    }
    if (existingEntries.length > 0
      && !isInitializedHome(requested.path)
      && input?.confirmAdopt !== true) {
      throw badRequest(
        'ADOPT_CONFIRM_REQUIRED',
        '这个目录已有内容。确认接管后只会补写 .ta-home 和缺失的模板/目录，不会覆盖已有文件。',
      )
    }
    const ensured = ensureHome(requested.path)
    const configChanged = !samePath(ensured.path, currentHome)
    const warnings = []
    if (configChanged) {
      await editTaHome(host, ensured.path)
    }
    rebindRuntime(host)
    const schedule = await syncReviewSchedule(host, configChanged ? currentHome : undefined)
    warnings.push(...(schedule.warnings ?? []))
    info(host, `TA 的家已初始化：${ensured.path}`)
    return {
      ...ensureResult(ensured.path, ensured),
      configChanged,
      warnings,
    }
  })
}

/**
 * 转生：保留 ReMe 与旧家，换一个全新的空家。
 * 失败时尽量恢复旧 runtime（配置尚未改）或对新家 rebind；已创建的新家不删除。
 */
export async function reincarnate(host, input) {
  assertLifecycleIdle(host)
  if (input?.confirm !== '转生') {
    throw badRequest('CONFIRM_REQUIRED', '请输入“转生”以确认转生')
  }
  const config = host?.config ?? {}
  const oldHome = config.taHome
  if (!isInitializedHome(oldHome)) {
    throw badRequest('NOT_INITIALIZED', 'TA 还没有家，请先初始化 TA 的家')
  }
  const target = validateNewHome(oldHome, input?.newHome)
  const lifecycle = lifecycleOf(host)
  lifecycle.operation = 'reincarnating'

  return runQueued(host, async () => {
    let configChanged = false
    let ensured
    const warnings = []
    try {
      stopRuntime(host)
      ensured = ensureHome(target.path)
      await editTaHome(host, target.path)
      configChanged = true
      rebindRuntime(host)
      const schedule = await syncReviewSchedule(host, oldHome)
      warnings.push(...(schedule.warnings ?? []))
      info(host, `TA 已转生：${oldHome} -> ${target.path}`)
      return { previousHome: oldHome, home: target.path, warnings }
    } catch (cause) {
      // 恢复：配置没改成 → 旧家继续可用；配置已指到新家 → 对新家 rebind。
      if (!configChanged) {
        try {
          startRuntime(host)
        } catch (recoverCause) {
          warnings.push(`恢复旧 runtime 失败：${describe(recoverCause)}`)
        }
        // 只清理本次刚创建的新家；用户原有空目录不能删。
        if (ensured?.created) {
          try {
            rmSync(target.path, { recursive: true, force: true })
          } catch (cleanupCause) {
            warnings.push(`清理未使用的新家失败：${describe(cleanupCause)}`)
          }
        }
      } else {
        try {
          rebindRuntime(host)
        } catch (recoverCause) {
          warnings.push(`新家 runtime 启动失败：${describe(recoverCause)}`)
        }
      }
      for (const message of warnings) warn(host, message)
      if (cause instanceof SettingsError && cause.status === 400) throw cause
      throw new SettingsError(500, 'REINCARNATE_FAILED', `转生失败：${describe(cause)}`)
    } finally {
      lifecycle.operation = null
    }
  })
}

/**
 * 销毁：只删当前带有效 .ta-home 标记的家，再交给 ReMe 维护逻辑。
 * ReMe 维护失败只记 warning，不影响“家已删除”的结果。
 */
export async function destroy(host, input) {
  assertLifecycleIdle(host)
  if (input?.confirm !== '销毁') {
    throw badRequest('CONFIRM_REQUIRED', '请输入“销毁”以确认销毁')
  }
  const config = host?.config ?? {}
  const home = config.taHome
  const removeRemeMemory = input?.removeRemeMemory === true
  if (removeRemeMemory) {
    if (input?.memoryConfirm !== '清空记忆') {
      throw badRequest('MEMORY_CONFIRM_REQUIRED', '要清空长期记忆，请输入“清空记忆”确认')
    }
    if (typeof config.remeDataDir !== 'string' || config.remeDataDir.length === 0) {
      throw badRequest(
        'REME_DIR_NOT_CONFIGURED',
        '要清空长期记忆，请先在高级配置里填写 ReMe 数据目录',
      )
    }
  }
  // 路径与标记校验必须在停 runtime 之前，避免非法请求打断正在工作的 TA。
  const target = assertDestroyableHome(home, { ctx: host?.ctx })
  const lifecycle = lifecycleOf(host)
  lifecycle.operation = 'destroying'

  return runQueued(host, async () => {
    try {
      stopRuntime(host)
      await quiesceHomeSessions(host, home)
      const removedSchedule = await removeReviewSchedule(host?.ctx, home, loggerOf(host))
      const warnings = [...(removedSchedule.warnings ?? [])]
      try {
        rmHome(target)
      } catch (cause) {
        for (const message of warnings) warn(host, message)
        if (fileExists(target)) {
          try {
            startRuntime(host)
          } catch (recoverCause) {
            warn(host, `删除失败后恢复 runtime 也失败：${describe(recoverCause)}`)
          }
        }
        throw new SettingsError(500, 'DESTROY_FAILED', `删除 TA 的家失败：${describe(cause)}`)
      }
      let reme = { skipped: true, reset: false, reason: 'kept', health: null, warnings: [] }
      if (removeRemeMemory) {
        const resetReme = typeof host?.resetReme === 'function' ? host.resetReme : resetRemeWorkspace
        try {
          reme = await resetReme({
            config,
            ctx: host?.ctx,
            logger: loggerOf(host),
            taHome: home,
          })
        } catch (cause) {
          reme = { skipped: true, reset: false, reason: 'error', warnings: [`ReMe 数据目录维护失败：${describe(cause)}`] }
        }
      }
      warnings.push(...(reme?.warnings ?? []))
      info(host, `TA 的本地档案已删除：${home}${removeRemeMemory ? '（含长期记忆）' : '（保留长期记忆）'}`)
      const memoryAction = !removeRemeMemory
        ? 'kept'
        : (reme?.reset === true ? 'cleared' : 'skipped')
      return {
        home,
        removed: true,
        reme: {
          action: memoryAction,
          skipped: reme?.skipped === true,
          reset: reme?.reset === true,
          reason: reme?.reason ?? null,
          health: reme?.health ?? null,
        },
        warnings,
      }
    } finally {
      lifecycle.operation = null
    }
  })
}

function rmHome(path) {
  rmSync(path, { recursive: true, force: true })
}

function fileExists(path) {
  return existsSync(path)
}
