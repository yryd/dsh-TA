import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig } from '../index.js'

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
