import { copyFileSync, mkdirSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { activePack, readStickerState, resolveStickerFile, stickerStatePath } from './load.js'
import { selectSticker, stickerEmotions } from './select.js'
import { todayText, writeAtomic } from '../storage/index.js'

const DEFAULT_MAX_PER_DAY = 12
const DEFAULT_MIN_GAP_MINUTES = 30
const pendingDeliveries = new WeakMap()
const deliveryListeners = new WeakSet()

function ensureDeliveryListener(ctx) {
  if (deliveryListeners.has(ctx) || typeof ctx.on !== 'function') return
  deliveryListeners.add(ctx)
  ctx.on('tools/result', (exec, result) => {
    const delivery = pendingDeliveries.get(exec)
    pendingDeliveries.delete(exec)
    if (delivery === undefined || result?.isError) return
    try {
      delivery.session.append('deliverables/presented', {
        turn: delivery.turn,
        callId: exec.callId,
        files: delivery.files,
      })
    } catch (error) {
      try { ctx.logger?.warn?.(error) } catch { /* logger optional */ }
    }
  })
}

function sessionCooldown(config, state, sessionId) {
  const today = todayText(config)
  const sessions = state && typeof state.sessions === 'object' && state.sessions !== null ? state.sessions : {}
  const previous = sessions[String(sessionId)] ?? {}
  return {
    sessions,
    previous,
    count: previous.day === today ? Number(previous.count) || 0 : 0,
  }
}

export function stickerTool(ctx, config) {
  ensureDeliveryListener(ctx)
  const pack = activePack(config)
  if (!pack) return null
  const emotions = stickerEmotions(config)
  return {
    name: 'ta_sticker',
    description: `Send at most one local reaction sticker per turn, and only when it naturally adds tone. Never use it instead of a substantive answer; prefer it for strong emotion or when there is little to say. After the tool call, if the result contains a markdown field, include that exact line in your final reply. Keep a short text reply too; never end the turn with only a sticker. Available emotions: ${emotions.join(', ')}.`,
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
      render: (_args, value) => {
        const visible = {
          ok: value.ok,
          emotion: value.emotion,
          text: value.text,
          pack: value.pack,
          version: value.version,
        }
        return [{ type: 'text', text: value.markdown
          ? `表情已准备。最终回复必须原样包含这行 Markdown：\n${value.markdown}\nSTICKER:${JSON.stringify(value)}`
          : `表情已发送。\nSTICKER:${JSON.stringify(visible)}` }]
      },
    },
    async execute(args, exec) {
      const emotion = String(args?.emotion ?? '').trim()
      if (!emotion) throw new Error('emotion is required')
      const state = readStickerState(config)
      const today = todayText(config)
      const session = exec?.agent?.session
      const sessionId = String(session?.id ?? 'unknown')
      const cooldown = sessionCooldown(config, state, sessionId)
      const maxPerDay = Number.isSafeInteger(config.stickerMaxPerDay) ? config.stickerMaxPerDay : DEFAULT_MAX_PER_DAY
      const minGapMinutes = Number.isFinite(config.stickerMinGapMinutes) ? config.stickerMinGapMinutes : DEFAULT_MIN_GAP_MINUTES
      const minGapMs = minGapMinutes * 60 * 1000
      if (cooldown.count >= maxPerDay) throw new Error('今天表情已经够多了')
      if (minGapMs > 0 && Number.isFinite(cooldown.previous.lastAt) && Date.now() - cooldown.previous.lastAt < minGapMs) {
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
      const isIm = sessionId.startsWith('dsh-im-session-')
      if (isIm) {
        try {
          const boundary = ctx.agents?.turnBoundaryOf?.(session)
          if (boundary?.openTurnStartSeq !== null && boundary?.lastTurn !== undefined) {
            pendingDeliveries.set(exec, {
              session,
              turn: boundary.lastTurn,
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
        sessions: {
          ...cooldown.sessions,
          [sessionId]: { day: today, count: cooldown.count + 1, lastAt: Date.now() },
        },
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
