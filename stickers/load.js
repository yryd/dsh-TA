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

function validPackDir(root, entry) {
  try {
    const target = realpathSync(resolve(root, entry.name))
    if (!within(root, target) || !statSync(target).isDirectory()) return null
    const manifest = JSON.parse(readFileSync(resolve(target, 'pack.json'), 'utf8'))
    if (manifest?.schemaVersion !== 1) return null
    if (typeof manifest.id !== 'string' || !SAFE_ID.test(manifest.id)) return null
    if (typeof manifest.version !== 'string' || !SAFE_ID.test(manifest.version)) return null
    if (!Array.isArray(manifest.stickers)) return null
    const stickers = manifest.stickers.filter(sticker => {
      if (typeof sticker?.id !== 'string' || !SAFE_ID.test(sticker.id)) return false
      if (!Array.isArray(sticker.emotion) || sticker.emotion.length === 0) return false
      if (typeof sticker.file !== 'string' || !SAFE_FILE.test(sticker.file)) return false
      const file = resolve(target, sticker.file)
      try {
        const real = realpathSync(file)
        return within(target, real) && statSync(real).isFile()
      } catch {
        return false
      }
    })
    if (stickers.length === 0) return null
    return { ...manifest, dir: target, name: entry.name, stickers }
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
