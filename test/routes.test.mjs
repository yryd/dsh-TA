import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { mountStickerRoute } from '../src/host/stickers/serve.js'
import { mountUsageRoute } from '../src/host/usage/serve.js'

function fakeContext(registered) {
  const scope = {
    webServer: {
      register(route) {
        registered.push(route)
        return () => {}
      },
    },
    effect(factory) {
      factory()
    },
    get(name) {
      return name === 'webServer' ? scope.webServer : undefined
    },
  }
  return {
    inject(names, callback) {
      assert.deepEqual(names, ['webServer'])
      callback(scope)
    },
  }
}

test('mounts the sticker route as anonymous', () => {
  const routes = []
  mountStickerRoute(fakeContext(routes), { taHome: '/tmp' })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/api/dsh-ta/stickers')
  assert.equal(routes[0].auth, 'anonymous')
})

test('mounts the usage route as authenticated', () => {
  const routes = []
  mountUsageRoute(fakeContext(routes), { taHome: '/tmp' })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/api/dsh-ta/usage')
  assert.equal(routes[0].auth, 'required')
})


function usageCall(route, { method = 'GET', url = '/', body } = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = {}
  let finish
  const done = new Promise(resolve => { finish = resolve })
  const response = {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers ?? {}
      return this
    },
    setHeader() {},
    end(data) {
      if (data !== undefined) this.body += String(data)
      finish()
    },
  }
  route.handler(request, response)
  return done.then(() => response)
}

function usageHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-usage-route-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'state', 'usage'), { recursive: true })
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
  const file = join(home, 'state', 'usage', `${date}.jsonl`)
  writeFileSync(file, '{"sessionId":"s","turn":1}\n')
  return { home, file }
}

test('POST /usage/reset requires the 清零 confirmation', async t => {
  const routes = []
  const { home, file } = usageHome(t)
  mountUsageRoute(fakeContext(routes), { taHome: home })
  const response = await usageCall(routes[0], {
    method: 'POST',
    url: '/api/dsh-ta/usage/reset',
    body: JSON.stringify({ confirm: '清空' }),
  })
  assert.equal(response.status, 400)
  assert.equal(JSON.parse(response.body).error.code, 'RESET_CONFIRM_REQUIRED')
  assert.equal(existsSync(file), true)
})

test('POST /usage/reset clears local usage files', async t => {
  const routes = []
  const { home, file } = usageHome(t)
  mountUsageRoute(fakeContext(routes), { taHome: home })
  const response = await usageCall(routes[0], {
    method: 'POST',
    url: '/api/dsh-ta/usage/reset',
    body: JSON.stringify({ confirm: '清零' }),
  })
  assert.equal(response.status, 200)
  const payload = JSON.parse(response.body)
  assert.equal(payload.ok, true)
  assert.equal(payload.data.files, 1)
  assert.equal(payload.data.records, 1)
  assert.equal(existsSync(file), false)
})

test('GET /usage/reset is rejected', async t => {
  const routes = []
  const { home } = usageHome(t)
  mountUsageRoute(fakeContext(routes), { taHome: home })
  const response = await usageCall(routes[0], { url: '/api/dsh-ta/usage/reset' })
  assert.equal(response.status, 405)
})
