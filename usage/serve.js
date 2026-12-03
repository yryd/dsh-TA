import { aggregateUsage, usageCsv } from './aggregate.js'

const ROOT = '/api/dsh-ta/usage'

export function mountUsageRoute(ctx, config) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['webServer'], scope => {
    const server = scope.webServer ?? scope.get?.('webServer')
    if (typeof server?.register !== 'function') return
    try {
      scope.effect(() => server.register({
        kind: 'prefix',
        path: ROOT,
        auth: 'required',
        handler: (request, response) => {
          const url = new URL(request.url ?? '/', 'http://localhost')
          const suffix = url.pathname.slice(ROOT.length)
          const report = aggregateUsage(config, {
            from: url.searchParams.get('from') ?? undefined,
            to: url.searchParams.get('to') ?? undefined,
          })
          if (suffix === '/export.csv') {
            response.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="dsh-ta-usage.csv"' })
            response.end(usageCsv(report))
            return
          }
          if (suffix !== '' && suffix !== '/' && suffix !== '/export.json') {
            response.writeHead(404); response.end(); return
          }
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(report))
        },
      }), 'dsh-ta usage route')
    } catch (error) {
      try { ctx.logger?.warn?.(error) } catch { /* logger optional */ }
    }
  })
}
