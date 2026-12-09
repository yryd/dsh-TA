import { normalizeConfig } from './config.js'
import { realPath } from './storage/index.js'

export function isTaSession(ctx, session, config = {}) {
  const settings = normalizeConfig(config)
  const header = session?.header
  if (!header || header.origin !== undefined) return false
  if (typeof header.cwd !== 'string' || header.cwd.length === 0) return false
  if (typeof settings.taHome !== 'string' || settings.taHome.length === 0) return false
  if (realPath(header.cwd) !== realPath(settings.taHome)) return false
  let preset
  try {
    preset = ctx?.agentPresets?.presetForSession?.(session)
  } catch {
    return false
  }
  return typeof preset === 'string' && settings.presets.includes(preset)
}


/** 薄触发维护会话：专用 preset，绝不与普通 TA 会话共用工具。 */
export function isMaintenanceSession(ctx, session, config = {}) {
  const settings = normalizeConfig(config)
  const header = session?.header
  if (!header || header.origin !== undefined) return false
  if (typeof header.cwd !== 'string' || header.cwd.length === 0) return false
  if (typeof settings.taHome !== 'string' || settings.taHome.length === 0) return false
  if (realPath(header.cwd) !== realPath(settings.taHome)) return false
  let preset
  try {
    preset = ctx?.agentPresets?.presetForSession?.(session)
  } catch {
    return false
  }
  return preset === 'ta-maintenance'
}
