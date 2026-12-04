import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../src/host/config.js'

test('normalizeConfig reads volatile fields live', () => {
  let home = '~/TATA/home'
  let enabled = true
  const config = normalizeConfig({
    taHome: { get: () => home },
    captureEnabled: { get: () => enabled },
    jurisdictions: { get: () => ['~/dsh'] },
    timezone: { get: () => 'Asia/Shanghai' },
  })
  assert.match(config.taHome, /TATA\/home$/)
  assert.equal(config.captureEnabled, true)
  home = '~/other-home'
  enabled = false
  assert.match(config.taHome, /other-home$/)
  assert.equal(config.captureEnabled, false)
  assert.deepEqual(config.jurisdictions, ['~/dsh'])
})

test('normalizeConfig provides sticker frequency defaults and overrides', () => {
  const defaults = normalizeConfig({})
  assert.equal(defaults.stickerMinGapMinutes, 30)
  assert.equal(defaults.stickerMaxPerDay, 12)
  const custom = normalizeConfig({ stickerMinGapMinutes: 0, stickerMaxPerDay: 3 })
  assert.equal(custom.stickerMinGapMinutes, 0)
  assert.equal(custom.stickerMaxPerDay, 3)
})
