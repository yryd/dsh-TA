import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../config.js'
import {
  addLocalDays, localClockText, localDateText, localWeekday, startOfLocalDay, todayText,
  zonedIso, zonedMidnightUtc,
} from '../storage.js'

function configOf(timeZone = 'Asia/Shanghai', extra = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-time-'))
  return normalizeConfig({ taHome: home, timezone: timeZone, ...extra })
}

test('zonedMidnightUtc 按 IANA 时区算本地日界', () => {
  assert.equal(zonedMidnightUtc('2026-12-04', 'Asia/Shanghai'), Date.UTC(2026, 11, 3, 16, 0, 0))
  assert.equal(zonedMidnightUtc('2026-12-04', 'UTC'), Date.UTC(2026, 11, 4, 0, 0, 0))
  // 2026-03-08 是美东夏令时开始（02:00 跳过），午夜仍是 EST(-5)。
  assert.equal(zonedMidnightUtc('2026-03-08', 'America/New_York'), Date.UTC(2026, 2, 8, 5, 0, 0))
  // 2026-11-01 是夏令时结束，午夜是 EDT(-4)。
  assert.equal(zonedMidnightUtc('2026-11-01', 'America/New_York'), Date.UTC(2026, 10, 1, 4, 0, 0))
  // 夏令时切换后的第二天仍按当地午夜。
  assert.equal(zonedMidnightUtc('2026-03-09', 'America/New_York'), Date.UTC(2026, 2, 9, 4, 0, 0))
})

test('startOfLocalDay 与 todayText 使用同一时区', () => {
  const config = configOf('Asia/Shanghai')
  const date = todayText(config)
  const midnight = startOfLocalDay(config, date)
  assert.equal(localDateText(config, midnight), date)
  assert.equal(localDateText(config, midnight - 1), addLocalDays(date, -1))
  assert.equal(localClockText(config, midnight), '00:00')
})

test('zonedIso 输出带真实偏移的本地时间', () => {
  assert.equal(zonedIso(configOf('Asia/Shanghai'), Date.UTC(2026, 11, 4, 15, 0, 3)), '2026-12-04T23:00:03+08:00')
  assert.equal(zonedIso(configOf('America/New_York'), Date.UTC(2026, 0, 15, 17, 0, 0)), '2026-01-15T12:00:00-05:00')
  assert.equal(zonedIso(configOf('America/New_York'), Date.UTC(2026, 6, 15, 16, 0, 0)), '2026-07-15T12:00:00-04:00')
})

test('addLocalDays 跨月跨年', () => {
  assert.equal(addLocalDays('2026-12-31', 1), '2027-01-01')
  assert.equal(addLocalDays('2026-03-01', -1), '2026-02-28')
  assert.equal(addLocalDays('2028-03-01', -1), '2028-02-29')
})

test('localWeekday 0 是周日', () => {
  assert.equal(localWeekday('2026-12-06', 'Asia/Shanghai'), 0)
  assert.equal(localWeekday('2026-12-04', 'Asia/Shanghai'), 5)
  assert.equal(localWeekday('2026-12-05', 'America/New_York'), 6)
})

test('未知时区回退到 Asia/Shanghai 而不是抛错', () => {
  const config = configOf('Not/AZone')
  assert.match(todayText(config), /^\d{4}-\d{2}-\d{2}$/)
  assert.equal(localClockText(config).length, 5)
})
