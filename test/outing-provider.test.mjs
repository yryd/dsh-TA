import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlToText, webProvider } from '../src/host/outing/providers/web.js'

test('htmlToText 去脚本/样式/标签并保留块级换行', () => {
  const text = htmlToText('<html><head><style>.x{}</style></head><body><script>alert(1)</script><h1>标题</h1><p>第一段 &amp; 内容</p><p>第二段</p></body></html>')
  assert.match(text, /标题/)
  assert.match(text, /第一段 & 内容/)
  assert.match(text, /第二段/)
  assert.equal(text.includes('<p>'), false)
  assert.equal(text.includes('alert(1)'), false)
  assert.ok(text.indexOf('第一段') < text.indexOf('第二段'))
})

test('webProvider.search 走 ctx.get("web") 并映射 sources', async () => {
  const calls = []
  const ctx = {
    get(name) {
      assert.equal(name, 'web')
      return {
        async search(request, signal) {
          calls.push({ request, signal })
          return {
            sources: [
              { title: '标题一', url: 'https://example.com/a', snippet: '摘要一' },
              { title: '', url: '', snippet: '无链接' },
            ],
          }
        },
      }
    },
  }
  const signal = new AbortController().signal
  const items = await webProvider.search(ctx, ' 关键词 ', { limit: 99, signal })
  assert.deepEqual(items, [{ title: '标题一', url: 'https://example.com/a', snippet: '摘要一' }])
  assert.equal(calls[0].request.query, '关键词')
  assert.equal(calls[0].request.maxResults, 10)
  assert.equal(calls[0].signal, signal)
})

test('webProvider.read 只接受 http(s)，提取 HTML 正文并截断', async () => {
  const ctx = {
    get: () => ({
      async fetch() {
        return {
          statusCode: 200,
          body: { kind: 'html', content: `<main><p>${'正文'.repeat(8000)}</p></main>` },
        }
      },
    }),
  }
  const text = await webProvider.read(ctx, 'https://example.com/page')
  assert.match(text, /正文/)
  assert.ok(text.length <= 12020, `length=${text.length}`)
  await assert.rejects(() => webProvider.read(ctx, 'file:///etc/passwd'), /http/)
  await assert.rejects(() => webProvider.read({ get: () => undefined }, 'https://x'), /web 服务/)
})
