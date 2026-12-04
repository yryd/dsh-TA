import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'

export function realPath(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  try {
    return realpathSync.native(value)
  } catch {
    return resolve(value)
  }
}

/** Resolve a path inside TA_HOME; throw when it escapes (symlinks included). */
export function withinHome(relative, config) {
  if (typeof relative !== 'string' || relative.length === 0) throw new Error('path is required')
  const base = realPath(config.taHome)
  const target = realPath(resolve(base, relative))
  if (target !== base && !target.startsWith(base + sep)) throw new Error('path is outside TA_HOME')
  return target
}
