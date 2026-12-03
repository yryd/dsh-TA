import { copyFileSync, mkdirSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { activePack, readStickerState, resolveStickerFile, stickerStatePath } from './load.js'
import { selectSticker, stickerEmotions } from './select.js'
import { todayText, writeAtomic } from '../storage.js'

const MAX_PER_DAY = 12
const MIN_GAP_MS = 30 * 60 * 1000

function cooldown(config, state) {
  const today = todayText(config)
  if (state.day !== today) return { count: 0 }
  return { count: Number(state.count) || 0 }
}

export function stickerTool(ctx, config) {
  const pack = activePack(config)
  if (!pack) return null
  const emotions = stickerEmotions(config)
  return {
    name: 'ta_sticker',
    description: `Send one local reaction sticker only when it naturally adds tone. Use at most one per turn, and do not replace a substantive answer. Available emotions: ${emotions.join(', ')}.`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        emotion: { type: 'string', description: `One of: ${emotions.join(', ')}` },
        variant: { type: 'string', description: 'Optional pack variant; defaults to the pack default.' },
      },
      required: ['emotion'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          emotion: { type: 'string' },
          text: { type: 'string' },
          image: { type: 'string' },
          imagePath: { type: 'string' },
          markdown: { type: 'string' },
          pack: { type: 'string' },
          version: { type: 'string' },
        },
        required: ['ok', 'emotion', 'text', 'image', 'imagePath', 'pack', 'version'],
      },
      render: (_args, value) => [{ type: 'text', text: value.markdown
        ? `表情已准备。最终回复必须原样包含这行 Markdown：\n${value.markdown}\nSTICKER:${JSON.stringify(value)}`
        : `表情已发送。\nSTICKER:${JSON.stringify(value)}` }],
    },
    async execute(args, exec) {
      const emotion = String(args?.emotion ?? '').trim()
      if (!emotion) throw new Error('emotion is required')
      const state = readStickerState(config)
      const today = todayText(config)
      const count = cooldown(config, state).count
      if (count >= MAX_PER_DAY) throw new Error('今天表情已经够多了')
      if (Number.isFinite(state.lastAt) && Date.now() - state.lastAt < MIN_GAP_MS) {
        throw new Error('刚刚已经发过表情，先缓一缓')
      }
      const selected = selectSticker(config, emotion, args?.variant)
      if (!selected) throw new Error(`没有这个情绪的表情：${emotion}`)
      const extension = extname(selected.file).toLowerCase() || '.png'
      const relative = `outbox/stickers/${randomUUID()}${extension}`
      const destination = resolve(config.taHome, relative)
      mkdirSync(resolve(config.taHome, 'outbox/stickers'), { recursive: true })
      const source = resolveStickerFile({ dir: selected.dir }, selected.file)
      if (!source) throw new Error('表情文件不可用')
      copyFileSync(source, destination)
      const image = `/api/dsh-ta/stickers/${encodeURIComponent(selected.pack)}/${encodeURIComponent(selected.version)}/${encodeURIComponent(selected.variant)}/${selected.file.split('/').map(encodeURIComponent).join('/')}`
      const session = exec?.agent?.session
      const isIm = String(session?.id ?? '').startsWith('dsh-im-session-')
      if (isIm) {
        try {
          const turn = ctx.agents?.turnBoundaryOf?.(session)?.lastTurn
          if (turn !== undefined && turn !== null) {
            session.append('deliverables/presented', {
              turn,
              callId: exec.callId,
              files: [{ path: destination, description: selected.text }],
            })
          }
        } catch {
          /* delivery is optional; the tool result still stands */
        }
      }
      writeAtomic(stickerStatePath(config), JSON.stringify({
        ...state,
        activePack: `${selected.pack}@${selected.version}`,
        activeVariant: selected.variant,
        day: today,
        count: count + 1,
        lastAt: Date.now(),
      }, null, 2) + '\n')
      return {
        ok: true,
        emotion,
        text: selected.text,
        image,
        imagePath: destination,
        ...(isIm ? {} : { markdown: `![表情](<${destination}>)` }),
        pack: selected.pack,
        version: selected.version,
      }
    },
  }
}
