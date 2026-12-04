import { createReadStream } from 'node:fs'
import { listPacks, resolveStickerFile } from './load.js'

const ROOT = '/api/dsh-ta/stickers'
const MIME = { '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }

export function mountStickerRoute(ctx, config) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['webServer'], scope => {
    const server = scope.webServer ?? scope.get?.('webServer')
    if (typeof server?.register !== 'function') return
    try {
      scope.effect(() => server.register({
        kind: 'prefix',
        path: ROOT,
        auth: 'anonymous',
        handler: (request, response) => {
          let parts
          try {
            const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
            parts = pathname.slice(ROOT.length + 1).split('/').map(decodeURIComponent)
          } catch {
            response.writeHead(400); response.end(); return
          }
          if (parts.length < 4) { response.writeHead(404); response.end(); return }
          const [id, version, variant, ...fileParts] = parts
          const pack = listPacks(config).find(item => item.id === id && item.version === version)
          if (!pack) { response.writeHead(404); response.end(); return }
          const relative = fileParts.join('/')
          const file = pack.stickers.find(item => (item.variants?.[variant] ?? pack.variants?.[variant] ?? item.file) === relative)
          const target = file ? resolveStickerFile(pack, relative) : null
          if (!target) { response.writeHead(404); response.end(); return }
          try {
            response.writeHead(200, { 'content-type': MIME[relative.slice(relative.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'public, max-age=86400' })
            const stream = createReadStream(target)
            stream.on('error', () => { if (!response.headersSent) response.writeHead(500); response.destroy() })
            response.on('close', () => stream.destroy())
            stream.pipe(response)
          } catch {
            response.writeHead(404); response.end()
          }
        },
      }), 'dsh-ta sticker route')
    } catch (error) {
      try { ctx.logger?.warn?.(error) } catch { /* logger optional */ }
    }
  })
}
