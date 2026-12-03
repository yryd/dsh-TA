import { activePack } from './load.js'

function token(value) {
  return String(value ?? '').trim().toLowerCase()
}

export function selectSticker(config, emotion, variant) {
  const pack = activePack(config)
  if (!pack) return null
  const wanted = token(emotion)
  const candidates = pack.stickers.filter(sticker => sticker.emotion.some(item => token(item) === wanted))
  if (candidates.length === 0) return null
  const selected = candidates[Math.floor(Math.random() * candidates.length)]
  const selectedVariant = typeof variant === 'string' && variant
    ? variant
    : (pack.defaultVariant ?? 'default')
  const file = selected.variants?.[selectedVariant] ?? pack.variants?.[selectedVariant] ?? selected.file
  return {
    pack: pack.id,
    version: pack.version,
    variant: selectedVariant,
    id: selected.id,
    text: selected.text ?? selected.emotion.join(' / '),
    file,
    dir: pack.dir,
  }
}

export function stickerEmotions(config) {
  const pack = activePack(config)
  if (!pack) return []
  return [...new Set(pack.stickers.flatMap(sticker => sticker.emotion))].sort()
}

export function stickerGuidance(config) {
  const pack = activePack(config)
  if (!pack) return ''
  return `You can occasionally send one local sticker with ta_sticker when it naturally adds tone. Use at most one per turn, never instead of a substantive answer. Prefer it for strong emotion or when there is little to say. After the tool call, if the tool result contains a markdown field, include that exact line in your final reply. Keep a short text reply too; do not end the turn with the sticker alone. The image must be in the assistant text, not only in the tool result. Available emotions: ${stickerEmotions(config).join(', ')}.`
}
