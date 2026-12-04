/**
 * TA 生命周期：初始化、转生。
 *
 * 两个入口都从 host 读取运行时依赖，并统一放进同一个串行队列里执行：
 *   host = { ctx, config, runtime, lifecycle, queue, logger, configEditor }
 *
 * lifecycle 是可变对象 { operation: null | 'reincarnating' }，
 * 供状态接口展示“正在转生”。所有写操作串行，失败不能把后续操作卡死。
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { SettingsError, badRequest, conflict } from './errors.js'
import {
  assertDestroyableHome, ensureHome, isTaHome, physicalPath, validateHomePath,
  validateNewHome,
} from './home.js'
import { removeReviewSchedule } from './schedule.js'
import { migrateHome } from './migration.js'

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

/**
 * 老家的判定：SOUL.md 非空，并且根 USER.md 或 认识/USER.md 至少一个非空。
 * 0.3 之前的老家没有 .ta-home 标记，只能靠人设文件认出来。
 */
function hasPersona(home) {
  const nonEmpty = name => {
    try {
      const file = join(home, name)
      return statSync(file).isFile() && readFileSync(file, 'utf8').trim() !== ''
    } catch {
      return false
    }
  }
  return nonEmpty('SOUL.md') && (nonEmpty('USER.md') || nonEmpty('认识/USER.md'))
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

/** 把若干配置项写进 profile；用于称呼、维护开关等设置页字段。 */
export async function editConfigValues(host, patch) {
  const editor = requireConfigEditor(host)
  const entry = host?.ctx?.fiber?.entry
  if (!entry) {
    throw new SettingsError(500, 'CONFIG_EDITOR_UNAVAILABLE', '无法写入配置：找不到插件配置项')
  }
  await editor.edit(entry, current => ({ ...current, ...patch }))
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

/** 维护引擎 abort 后等待其真正退出；超时只记录 warning。 */
async function waitRuntimeIdle(host, timeoutMs = QUIESCE_TIMEOUT_MS) {
  const runtime = host?.runtime
  if (!runtime || typeof runtime.whenIdle !== 'function') return
  try {
    await Promise.race([
      Promise.resolve(runtime.whenIdle()).catch(() => {}),
      new Promise(resolvePromise => setTimeout(resolvePromise, timeoutMs)),
    ])
  } catch {
    /* idle 等待失败不阻塞生命周期 */
  }
}

function rebindRuntime(host) {
  const runtime = host?.runtime
  if (runtime && typeof runtime.rebind === 'function') return runtime.rebind()
  stopRuntime(host)
  return startRuntime(host)
}

/** 删除旧家前尽力停止/等待运行中的 TA 会话；超时只记录 warning。 */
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
      agent.cancel?.({ kind: 'hook', reason: 'ta-reincarnate-cleanup' })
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
  return conflict('LIFECYCLE_BUSY', 'TA 正在转生中，请稍候再试')
}

function assertLifecycleIdle(host) {
  if (lifecycleOf(host).operation) throw busyError()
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
      const migration = await migrateHome({ config: host.config, ctx: host.ctx, logger: loggerOf(host) })
      info(host, `TA 的家已存在，补齐标记/模板：${ensured.path}`)
      return {
        ...ensureResult(ensured.path, ensured),
        configChanged: false,
        warnings: migration.warnings ?? [],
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
    const migration = await migrateHome({ config: host.config, ctx: host.ctx, logger: loggerOf(host) })
    warnings.push(...(migration.warnings ?? []))
    info(host, `TA 的家已初始化：${ensured.path}`)
    return {
      ...ensureResult(ensured.path, ensured),
      configChanged,
      warnings,
    }
  })
}

/**
 * 转生：保留 ReMe 记忆，换一个全新的空家。
 * 默认保留旧家；用户显式勾选并确认时，切换成功后删除旧家。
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
  const deleteOldHome = input?.deleteOldHome === true
  if (deleteOldHome) {
    if (input?.deleteConfirm !== '删除旧家') {
      throw badRequest('DELETE_CONFIRM_REQUIRED', '要删除旧家，请输入“删除旧家”确认')
    }
    // 在动任何东西之前先验证旧家可以安全删除。
    assertDestroyableHome(oldHome, { ctx: host?.ctx })
  }
  const target = validateNewHome(oldHome, input?.newHome)
  const lifecycle = lifecycleOf(host)
  lifecycle.operation = 'reincarnating'

  return runQueued(host, async () => {
    let configChanged = false
    let oldHomeDeleted = false
    let ensured
    const warnings = []
    try {
      stopRuntime(host)
      await waitRuntimeIdle(host)
      ensured = ensureHome(target.path)
      await editTaHome(host, target.path)
      configChanged = true
      rebindRuntime(host)
      const migration = await migrateHome({ config: host.config, ctx: host.ctx, logger: loggerOf(host) })
      warnings.push(...(migration.warnings ?? []))
      if (!samePath(oldHome, target.path)) {
        const removed = await removeReviewSchedule(host.ctx, oldHome, loggerOf(host))
        warnings.push(...(removed.warnings ?? []))
      }
      if (deleteOldHome) {
        try {
          await waitRuntimeIdle(host)
          await quiesceHomeSessions(host, oldHome)
          rmSync(physicalPath(oldHome), { recursive: true, force: true })
          oldHomeDeleted = true
          info(host, `旧家已删除：${oldHome}`)
        } catch (cleanupCause) {
          warnings.push(`旧家删除失败，旧家仍保留：${describe(cleanupCause)}`)
          warn(host, warnings[warnings.length - 1])
        }
      }
      info(host, `TA 已转生：${oldHome} -> ${target.path}${oldHomeDeleted ? '（旧家已删除）' : '（旧家保留）'}`)
      return { previousHome: oldHome, home: target.path, oldHomeDeleted, warnings }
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
