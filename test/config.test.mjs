import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, systemTimeZone } from '../src/host/config.js'

test('normalizeConfig reads volatile fields live', () => {
  let home = '~/TA'
  let enabled = true
  const config = normalizeConfig({
    taHome: { get: () => home },
    captureEnabled: { get: () => enabled },
    jurisdictions: { get: () => ['~/project'] },
    timezone: { get: () => 'Asia/Shanghai' },
  })
  assert.match(config.taHome, /TA$/)
  assert.equal(config.captureEnabled, true)
  home = '~/TA2'
  enabled = false
  assert.match(config.taHome, /TA2$/)
  assert.equal(config.captureEnabled, false)
  assert.deepEqual(config.jurisdictions, ['~/project'])
  assert.equal(config.timezone, 'Asia/Shanghai')
  assert.equal(config.timezoneExplicit, true)
})

test('home / ReMe / jurisdiction 默认空，不指向个人路径', () => {
  const config = normalizeConfig({})
  assert.equal(config.taHome, '')
  assert.equal(config.remeEndpoint, '')
  assert.deepEqual(config.jurisdictions, [])
  assert.equal(config.timezone, systemTimeZone())
  assert.equal(config.timezoneExplicit, false)
})

test('normalizeConfig provides sticker frequency defaults and overrides', () => {
  const defaults = normalizeConfig({})
  assert.equal(defaults.stickerMinGapMinutes, 30)
  assert.equal(defaults.stickerMaxPerDay, 12)
  const custom = normalizeConfig({ stickerMinGapMinutes: 0, stickerMaxPerDay: 3 })
  assert.equal(custom.stickerMinGapMinutes, 0)
  assert.equal(custom.stickerMaxPerDay, 3)
})
