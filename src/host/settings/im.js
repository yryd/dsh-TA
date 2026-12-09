/**
 * im-connect 只读检测。
 *
 * 只读 config.imConnectDir 下的 channels.json 与 sessions.json，绝不修改文件，
 * 也绝不把 appSecret / config / chatId / sessionId 等内部字段返回给设置页。
 */

import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { realPath } from '../storage/index.js'

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** IM Connect 是否真的在运行；不能只凭配置目录判断。null 表示当前上下文无法确认。 */
export function imPluginActive(ctx) {
  const pkg = '@michengai/dsh-im-connect'
  try {
    // Loader.entries() 会遍历 bundle 内嵌行；只有真正加载出 fiber 的行才算启用。
    const loader = ctx?.get?.('loader')
    if (typeof loader?.entries === 'function') {
      for (const entry of loader.entries()) {
        if (entry?.options?.name !== pkg) continue
        return entry.disabled !== true && entry.fiber !== undefined
      }
      return false
    }
    const editor = ctx?.get?.('configEditor')
    if (typeof editor?.entries === 'function') {
      return editor.entries().some(entry => entry?.options?.name === pkg && entry.disabled !== true)
    }
    const service = ctx?.get?.('config')
    if (service?.resolveConfigByPackage) {
      return service.resolveConfigByPackage(pkg) !== undefined
    }
    return null
  } catch {
    return null
  }
}

/**
 * 读取一个 JSON 文件，返回 { value } / { missing: true } / { invalid: true } / { error: true }。
 * 任何异常都不要向上抛：设置页需要的是可展示的错误文案。
 */
function readJson(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (cause) {
    return cause?.code === 'ENOENT' ? { missing: true } : { error: true }
  }
  try {
    return { value: JSON.parse(text) }
  } catch {
    return { invalid: true }
  }
}

/** sessions.json 中是否存在该 channel 的 :dm: 绑定。 */
function hasDirectBinding(channelId, sessions) {
  for (const [key, binding] of Object.entries(sessions)) {
    if (!key.includes(':dm:') || !isPlainObject(binding)) continue
    if (key.startsWith(`${channelId}:dm:`) || binding.channel === channelId) return true
  }
  return false
}

/** 只挑选安全字段，账号配置里的密钥等内部信息一律不返回。 */
function accountView(key, channel, taHomePhysical, sessions, homeValid) {
  const id = typeof channel.id === 'string' && channel.id ? channel.id : key
  const cwd = typeof channel.cwd === 'string' ? channel.cwd : ''
  const agentPreset = typeof channel.agentPreset === 'string' ? channel.agentPreset : ''
  const privateAccess = typeof channel.privateAccess === 'string' ? channel.privateAccess : ''
  const groupAccess = typeof channel.groupAccess === 'string' ? channel.groupAccess : ''
  const platform = typeof channel.platform === 'string' && channel.platform
    ? channel.platform
    : (id.includes('_') ? id.slice(0, id.indexOf('_')) : '')
  const name = typeof channel.name === 'string' && channel.name.trim() ? channel.name : id

  const reasons = []
  if (!homeValid) reasons.push('TA 家不存在')
  else if (!taHomePhysical || realPath(cwd) !== taHomePhysical) reasons.push('工作目录不是 TA 的家')
  if (agentPreset !== 'ta') reasons.push('没有使用 ta 预设')
  if (groupAccess !== 'disabled') reasons.push('群聊权限没有关闭')
  if (privateAccess !== 'approved') reasons.push('私聊权限不是仅批准用户')
  if (channel.enabled === false) reasons.push('账号已停用')

  return {
    id,
    name,
    platform,
    compatible: reasons.length === 0,
    cwd,
    agentPreset,
    privateAccess,
    groupAccess,
    bound: hasDirectBinding(id, sessions),
    reasons,
  }
}

/**
 * 读取 IM 集成状态。
 * 返回 { installed, compatible, accounts, error? }。
 * installed：目录存在即视为已安装（channels.json 缺失时尤其依赖目录判断）。
 */
export function readImState(config, ctx) {
  const dir = typeof config?.imConnectDir === 'string' ? config.imConnectDir : ''
  const configured = dir.length > 0 && isDirectory(dir)
  const pluginActive = imPluginActive(ctx)
  const homeValid = typeof config?.taHome === 'string' && config.taHome.length > 0 && isDirectory(config.taHome)
  const active = pluginActive === true
    || (pluginActive === null && configured && typeof ctx?.get !== 'function')
  const base = {
    installed: active,
    configured,
    pluginActive,
    compatible: false,
    accounts: [],
  }
  if (!configured) return { ...base, state: 'not-configured' }
  if (!active) return { ...base, state: 'plugin-inactive' }

  const channelsRead = readJson(join(dir, 'channels.json'))
  if (channelsRead.missing) return { ...base, state: 'not-configured' }
  if (channelsRead.error) return { ...base, state: 'error', error: '无法读取 im-connect 账号配置（channels.json）' }
  if (channelsRead.invalid) return { ...base, state: 'error', error: 'im-connect 账号配置（channels.json）不是有效的 JSON' }
  if (!isPlainObject(channelsRead.value)) return { ...base, state: 'error', error: 'im-connect 账号配置格式不正确' }

  // sessions.json 缺失是正常情况（还没绑定过会话），解析失败则要提示但保留账号列表。
  const sessionsRead = readJson(join(dir, 'sessions.json'))
  let sessions = {}
  let error
  if (sessionsRead.value !== undefined) {
    if (isPlainObject(sessionsRead.value)) {
      sessions = sessionsRead.value
    } else {
      error = 'im-connect 会话绑定格式不正确'
    }
  } else if (sessionsRead.invalid) {
    error = 'im-connect 会话绑定（sessions.json）不是有效的 JSON'
  } else if (sessionsRead.error) {
    error = '无法读取 im-connect 会话绑定（sessions.json）'
  }

  const taHomePhysical = realPath(typeof config?.taHome === 'string' ? config.taHome : '')
  const channelMap = isPlainObject(channelsRead.value.channels) ? channelsRead.value.channels : {}
  const accounts = []
  for (const [key, channel] of Object.entries(channelMap)) {
    if (!isPlainObject(channel)) continue
    accounts.push(accountView(key, channel, taHomePhysical, sessions, homeValid))
  }
  const compatible = accounts.some(account => account.compatible)
  const state = compatible ? 'ready' : (accounts.length === 0 ? 'no-account' : 'incompatible')

  return {
    ...base,
    compatible,
    accounts,
    state,
    ...(error ? { error } : {}),
  }
}

/**
 * 派生的 IM 注入模式：
 * - imOwnerOnly=false → reduced
 * - 已绑定的 IM 账号 >1 → reduced（多绑定不是一个人）
 * - 否则 owner
 */
export function imModeFor(config, ctx) {
  if (config?.imOwnerOnly === false) return 'reduced'
  try {
    const state = readImState(config, ctx)
    const bound = (state.accounts ?? []).filter(account => account.bound === true).length
    return bound > 1 ? 'reduced' : 'owner'
  } catch {
    return 'owner'
  }
}
