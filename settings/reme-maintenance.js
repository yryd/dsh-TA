/**
 * ReMe 数据目录维护（只服务销毁流程）。
 *
 * 目标：停止 ReMe 服务 → 删除并重建 workspace 目录 → 重新启动 → 健康检查。
 * 安全原则：
 * - 只接受配置里的绝对 remeDataDir，并且必须像 ReMe workspace；
 * - 先把 docker compose 服务停掉，只有 down 成功后才删除目录；
 * - 全程使用 execFile（不经过 shell），参数固定，绝不把任意路径拼进命令；
 * - 任何一步失败都只返回 warning，不阻塞“家已销毁”的结果。
 */

import { execFile as nodeExecFile } from 'node:child_process'
import {
  chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { expandUserPath, physicalPath } from './home.js'

/** 认作 ReMe workspace 的标志目录，命中任意一个即可。 */
const WORKSPACE_MARKERS = ['session', 'daily', 'metadata', 'resource']

/** 不允许被当成 ReMe 数据目录的宿主目录。 */
const PROTECTED_ENV = ['DSH_PROFILE_DIR', 'DSH_HOME', 'DSH_INSTALL_DIR']

const COMPOSE_TIMEOUT_MS = 60_000
const DEFAULT_HEALTH_TIMEOUT_MS = 20_000
const DEFAULT_HEALTH_INTERVAL_MS = 1_000

function describe(cause) {
  if (!cause) return '未知错误'
  const message = cause instanceof Error ? cause.message : String(cause)
  const stderr = typeof cause.stderr === 'string' ? cause.stderr.trim() : ''
  if (!stderr) return message
  const lastLine = stderr.split('\n').map(line => line.trim()).filter(Boolean).pop()
  return lastLine ? `${message}（${lastLine}）` : message
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, ms))
}

/**
 * 同时兼容 node:child_process.execFile 的回调风格与测试注入的 Promise 风格。
 * 注入函数可以返回 Promise，也可以调用第四个参数 callback。
 */
function runProcess(exec, file, args, options) {
  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false
    const finish = (error, stdout, stderr) => {
      if (settled) return
      settled = true
      if (error) {
        if (error instanceof Error) {
          error.stdout = stdout
          error.stderr = stderr
        }
        rejectPromise(error)
      } else {
        resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      }
    }
    let result
    try {
      result = exec(file, args, options, finish)
    } catch (cause) {
      finish(cause)
      return
    }
    if (result && typeof result.then === 'function') {
      result.then(value => {
        if (settled) return
        if (value && typeof value === 'object' && ('stdout' in value || 'stderr' in value)) {
          finish(null, value.stdout, value.stderr)
        } else {
          finish(null, '', '')
        }
      }, cause => finish(cause))
    }
  })
}

function dockerCompose(exec, composeFile, deployDir, args) {
  return runProcess(exec, 'docker', ['compose', '-f', composeFile, ...args], {
    cwd: deployDir,
    timeout: COMPOSE_TIMEOUT_MS,
    windowsHide: true,
  })
}

/**
 * 保护路径：根目录、用户主目录本身，以及项目/DSH/工作区目录本身或祖先。
 *
 * `process.cwd()` 可能是用户主目录（DSH 从 HOME 启动时的常见情况），此时不能
 * 因为数据目录位于 HOME 内部就拒绝；但 DSH profile / install 目录内部一律拒绝。
 */
function protectedRoots(ctx) {
  const cwd = physicalPath(process.cwd())
  const home = physicalPath(process.env.HOME || homedir())
  const roots = [{ path: cwd, inside: cwd !== home }]
  for (const key of PROTECTED_ENV) {
    if (process.env[key]) roots.push({ path: physicalPath(process.env[key]), inside: true })
  }
  try {
    const workspaces = ctx?.get?.('workspaceRegistry')?.list?.()
    for (const workspace of Array.isArray(workspaces) ? workspaces : []) {
      if (typeof workspace?.path === 'string' && workspace.path) {
        roots.push({ path: physicalPath(workspace.path), inside: true })
      }
    }
  } catch {
    /* 工作区注册表可选 */
  }
  return roots.filter(root => root.path)
}

function unsafeTargetReason(target, ctx, taHome) {
  const physical = physicalPath(target)
  if (physical === '/') return 'ReMe 数据目录不能是文件系统根目录'
  const home = physicalPath(process.env.HOME || homedir())
  if (home && physical === home) return 'ReMe 数据目录不能是用户主目录本身'
  if (physical === physicalPath('/home')) return 'ReMe 数据目录不能是 /home'
  if (typeof taHome === 'string' && taHome) {
    const ta = physicalPath(taHome)
    if (physical === ta) return 'ReMe 数据目录不能是 TA 的家本身'
    if (physical.startsWith(ta + sep)) return 'ReMe 数据目录不能位于 TA 的家内部'
    if (ta.startsWith(physical + sep)) return 'ReMe 数据目录不能是 TA 的家的上级目录'
  }
  for (const root of protectedRoots(ctx)) {
    if (physical === root.path) return `ReMe 数据目录不能是受保护目录：${root.path}`
    if (root.path.startsWith(physical + sep)) return `ReMe 数据目录不能是受保护目录的上级：${root.path}`
    if (root.inside && physical.startsWith(root.path + sep)) {
      return `ReMe 数据目录不能位于受保护目录内部：${root.path}`
    }
  }
  return undefined
}

function looksLikeRemeWorkspace(target) {
  try {
    const names = new Set(readdirSync(target))
    return WORKSPACE_MARKERS.some(name => names.has(name))
  } catch {
    return false
  }
}

/** 按约定顺序找 docker-compose.yml；返回绝对文件路径或 undefined。 */
function findComposeFile(target) {
  const parent = dirname(target)
  const candidates = [
    join(target, 'docker-compose.yml'),
    join(parent, 'reme', 'docker-compose.yml'),
    join(parent, 'docker-compose.yml'),
  ]
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate
    } catch {
      /* 继续找下一个候选 */
    }
  }
  return undefined
}

/** 健康检查最多等待 timeoutMs；返回 healthy / unhealthy / skipped。 */
async function waitForHealth(config, fetchImpl, timeoutMs, intervalMs) {
  if (typeof fetchImpl !== 'function') return 'skipped'
  const endpoint = String(config?.remeEndpoint ?? '').replace(/\/+$/, '')
  if (!endpoint) return 'skipped'
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (Date.now() <= deadline) {
    try {
      const remaining = deadline - Date.now()
      const attemptTimeout = Math.min(3_000, Math.max(250, remaining))
      const signal = typeof AbortSignal?.timeout === 'function'
        ? AbortSignal.timeout(attemptTimeout)
        : undefined
      const response = await fetchImpl(`${endpoint}/health_check`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        signal,
      })
      if (response?.ok) {
        let data
        try {
          data = await response.json()
        } catch {
          data = undefined
        }
        const unhealthy = data?.success === false || data?.metadata?.health?.healthy === false
        if (!unhealthy) return 'healthy'
      }
    } catch {
      /* 服务可能还在启动，继续轮询 */
    }
    if (Date.now() >= deadline) break
    await sleep(Math.max(1, intervalMs))
  }
  return 'unhealthy'
}

function skippedResult(reason, warnings) {
  return { skipped: true, reset: false, reason, health: undefined, warnings }
}

/**
 * 重置配置中的 ReMe workspace 目录。
 *
 * 返回 { skipped, reset, reason, health, warnings }：
 * - skipped=true 表示没有动目录（未配置、路径不安全、不像 workspace、没有 compose、停止失败等）；
 * - reset=true 表示目录已删除重建、服务已尝试启动；
 * - warnings 是给销毁接口合并展示的中文提示，永不抛错。
 */
export async function resetRemeWorkspace(options = {}) {
  const {
    config,
    ctx,
    logger,
    execFile = nodeExecFile,
    fetchImpl = globalThis.fetch,
    healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
    healthIntervalMs = DEFAULT_HEALTH_INTERVAL_MS,
    taHome,
  } = options
  const warnings = []

  try {
    const raw = config?.remeDataDir
    if (typeof raw !== 'string' || raw.trim() === '') {
      return skippedResult('not-configured', warnings)
    }
    const expanded = expandUserPath(raw)
    if (!expanded || !isAbsolute(expanded)) {
      warnings.push('remeDataDir 不是绝对路径，已跳过 ReMe 数据目录清理')
      return skippedResult('invalid-path', warnings)
    }
    const target = resolve(expanded)
    const unsafeReason = unsafeTargetReason(target, ctx, taHome)
    if (unsafeReason) {
      warnings.push(`${unsafeReason}，已跳过 ReMe 数据目录清理`)
      return skippedResult('unsafe-path', warnings)
    }
    if (!existsSync(target)) return skippedResult('missing', warnings)
    let targetStat
    try {
      targetStat = statSync(target)
    } catch (cause) {
      warnings.push(`无法读取 ReMe 数据目录：${describe(cause)}`)
      return skippedResult('unreadable', warnings)
    }
    if (!targetStat.isDirectory()) {
      warnings.push('remeDataDir 不是目录，已跳过 ReMe 数据目录清理')
      return skippedResult('not-directory', warnings)
    }
    if (!looksLikeRemeWorkspace(target)) {
      warnings.push('remeDataDir 看起来不像 ReMe workspace（缺少 session/daily/metadata/resource），已跳过删除')
      return skippedResult('not-workspace', warnings)
    }

    const composeFile = findComposeFile(target)
    if (!composeFile) {
      warnings.push('找不到 ReMe 的 docker-compose.yml，无法安全停止服务，已跳过删除')
      return skippedResult('compose-missing', warnings)
    }
    const deployDir = dirname(composeFile)
    if (physicalPath(composeFile).startsWith(physicalPath(target) + sep)) {
      warnings.push('docker-compose.yml 位于 ReMe 数据目录内部，删除目录会破坏部署，已跳过')
      return skippedResult('compose-inside', warnings)
    }

    try {
      await dockerCompose(execFile, composeFile, deployDir, ['down'])
      logger?.info?.(`[dsh-ta] 已停止 ReMe 服务：${composeFile}`)
    } catch (cause) {
      warnings.push(`停止 ReMe 服务失败，未删除数据目录：${describe(cause)}`)
      return skippedResult('stop-failed', warnings)
    }

    try {
      rmSync(target, { recursive: true, force: true })
      mkdirSync(target, { recursive: true, mode: 0o755 })
      try {
        chmodSync(target, 0o755)
      } catch {
        /* 权限修正是尽力而为 */
      }
    } catch (cause) {
      warnings.push(`删除或重建 ReMe 数据目录失败：${describe(cause)}`)
      // 目录没清干净也尽量把服务拉回来，避免 ReMe 一直停着。
      try {
        await dockerCompose(execFile, composeFile, deployDir, ['up', '-d'])
      } catch (upCause) {
        warnings.push(`尝试重新启动 ReMe 也失败：${describe(upCause)}`)
      }
      return skippedResult('reset-failed', warnings)
    }

    try {
      await dockerCompose(execFile, composeFile, deployDir, ['up', '-d'])
      logger?.info?.(`[dsh-ta] 已重建 ReMe 数据目录：${target}`)
    } catch (cause) {
      warnings.push(`ReMe 数据目录已清理，但启动服务失败：${describe(cause)}`)
      return { skipped: false, reset: true, reason: 'start-failed', health: undefined, warnings }
    }

    const health = await waitForHealth(config, fetchImpl, healthTimeoutMs, healthIntervalMs)
    if (health !== 'healthy' && health !== 'skipped') {
      warnings.push('ReMe 服务已启动，但健康检查未在限定时间内通过，请稍后手动确认')
    }
    return { skipped: false, reset: true, reason: null, health, warnings }
  } catch (cause) {
    warnings.push(`ReMe 数据目录维护失败：${describe(cause)}`)
    return skippedResult('error', warnings)
  }
}
