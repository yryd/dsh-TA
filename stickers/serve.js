import { createReadStream, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { listPacks } from './load.js'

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
          const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
          const parts = pathname.slice(ROOT.length + 1).split('/').map(decodeURIComponent)
          if (parts.length < 4) { response.writeHead(404); response.end(); return }
          const [id, version, variant, ...fileParts] = parts
          const pack = listPacks(config).find(item => item.id === id && item.version === version)
          if (!pack) { response.writeHead(404); response.end(); return }
          const relative = fileParts.join('/')
          const file = pack.stickers.find(item => (item.variants?.[variant] ?? item.file) === relative)
          if (!file) { response.writeHead(404); response.end(); return }
          const target = resolve(pack.dir, relative)
          try {
            if (!statSync(target).isFile()) throw new Error('not file')
            response.writeHead(200, { 'content-type': MIME[relative.slice(relative.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream', 'cache-control': 'public, max-age=86400' })
            createReadStream(target).pipe(response)
          } catch {
            response.writeHead(404); response.end()
          }
        },
      }), 'dsh-ta sticker route')
    } catch {
      /* image route optional */
    }
  })
}
