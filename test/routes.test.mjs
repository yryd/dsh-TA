import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountStickerRoute } from '../stickers/serve.js'
import { mountUsageRoute } from '../usage/serve.js'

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
