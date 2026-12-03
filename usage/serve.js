import { aggregateUsage, usageCsv } from './aggregate.js'
import { resetUsage } from './ledger.js'

const ROOT = '/api/dsh-ta/usage'
const BODY_LIMIT = 4096

function sendJson(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(JSON.stringify(payload))
}

/** 读取很小的 JSON 确认体；超过上限或格式错误都走 4xx。 */
function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (status, message) => {
      if (settled) return
      settled = true
      reject(Object.assign(new Error(message), { status }))
    }
    request.on('data', chunk => {
      if (settled) return
      size += chunk.length
      if (size > BODY_LIMIT) {
        fail(413, '确认信息过大')
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8')
      if (!text.trim()) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch {
        fail(400, '确认信息不是合法 JSON')
      }
    })
    request.on('error', () => fail(400, '读取请求失败'))
  })
}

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
          if (suffix === '/reset' || suffix === '/reset/') {
            if (String(request.method ?? 'GET').toUpperCase() !== 'POST') {
              response.setHeader?.('allow', 'POST')
              sendJson(response, 405, {
                ok: false,
                error: { code: 'METHOD_NOT_ALLOWED', message: '清零只支持 POST' },
              })
              return
            }
            void readJsonBody(request).then(body => {
              if (body?.confirm !== '清零') {
                sendJson(response, 400, {
                  ok: false,
                  error: { code: 'RESET_CONFIRM_REQUIRED', message: '请输入“清零”确认' },
                })
                return
              }
              const result = resetUsage(config)
              sendJson(response, 200, { ok: true, data: { cleared: true, ...result } })
            }).catch(error => {
              sendJson(response, error?.status === 413 ? 413 : 400, {
                ok: false,
                error: {
                  code: error?.status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
                  message: error instanceof Error ? error.message : '确认失败',
                },
              })
            })
            return
          }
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
