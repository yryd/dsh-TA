/** Local sticker packs. Assets are user-installed; nothing is bundled in npm. */
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/
const SAFE_FILE = /\.(png|gif|webp|jpg|jpeg)$/i

export function stickerStatePath(config) {
  return resolve(config.taHome, 'state/stickers.json')
}

export function readStickerState(config) {
  try {
    const value = JSON.parse(readFileSync(stickerStatePath(config), 'utf8'))
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

export function packsRoot(config) {
  return resolve(config.taHome, 'stickers/packs')
}

function within(root, candidate) {
  const path = resolve(candidate)
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function resolveStickerFile(pack, relative) {
  if (typeof relative !== 'string' || relative.length === 0 || isAbsolute(relative)) return null
  if (!SAFE_FILE.test(relative) || relative.split(/[\\/]/).includes('..')) return null
  try {
    const target = realpathSync(resolve(pack.dir, relative))
    if (!within(pack.dir, target) || !statSync(target).isFile()) return null
    return target
  } catch {
    return null
  }
}

function validPackDir(root, entry) {
  try {
    const target = realpathSync(resolve(root, entry.name))
    if (!within(root, target) || !statSync(target).isDirectory()) return null
    const manifest = JSON.parse(readFileSync(resolve(target, 'pack.json'), 'utf8'))
    if (manifest?.schemaVersion !== 1) return null
    if (typeof manifest.id !== 'string' || !SAFE_ID.test(manifest.id)) return null
    if (typeof manifest.version !== 'string' || !SAFE_ID.test(manifest.version)) return null
    if (!Array.isArray(manifest.stickers)) return null
    const declared = manifest.variants
    let variants = {}
    if (Array.isArray(declared)) {
      // Legacy local packs declare variant names only; per-sticker variants carry the files.
      if (!declared.every(variant => typeof variant === 'string' && SAFE_ID.test(variant))) return null
    } else if (declared !== undefined) {
      if (typeof declared !== 'object' || declared === null) return null
      variants = { ...declared }
    }
    const pack = { ...manifest, dir: target, name: entry.name, variants }
    for (const [variant, file] of Object.entries(variants)) {
      if (!SAFE_ID.test(variant) || resolveStickerFile(pack, file) === null) return null
    }
    const stickers = manifest.stickers.map(sticker => {
      if (typeof sticker?.id !== 'string' || !SAFE_ID.test(sticker.id)) return null
      if (!Array.isArray(sticker.emotion) || sticker.emotion.length === 0) return null
      if (typeof sticker.file !== 'string' || resolveStickerFile(pack, sticker.file) === null) return null
      const localVariants = {}
      if (sticker.variants !== undefined) {
        if (typeof sticker.variants !== 'object' || sticker.variants === null || Array.isArray(sticker.variants)) return null
        for (const [variant, file] of Object.entries(sticker.variants)) {
          if (!SAFE_ID.test(variant) || resolveStickerFile(pack, file) === null) return null
          localVariants[variant] = file
        }
      }
      return { ...sticker, variants: localVariants }
    }).filter(Boolean)
    if (stickers.length === 0) return null
    return { ...pack, stickers }
  } catch {
    return null
  }
}

export function listPacks(config) {
  const root = packsRoot(config)
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter(entry => entry.isDirectory())
    .map(entry => validPackDir(root, entry))
    .filter(Boolean)
}

export function activePack(config) {
  const state = readStickerState(config)
  const packs = listPacks(config)
  const requested = typeof state.activePack === 'string' ? state.activePack : ''
  return packs.find(pack => `${pack.id}@${pack.version}` === requested)
    ?? packs.find(pack => pack.id === requested)
    ?? (packs.length === 1 ? packs[0] : null)
}
