import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import {
  markConsumed, readConsumption, writeConsumption,
} from '../src/host/maintenance/consumption.js'
import { cleanupOutings } from '../src/host/outing/cleanup.js'
import { addLocalDays, todayText } from '../src/host/storage/index.js'

function world() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-ta-consumption-'))
  mkdirSync(join(home, 'outings'), { recursive: true })
  mkdirSync(join(home, 'state'), { recursive: true })
  const config = normalizeConfig({ taHome: home, timezone: 'Asia/Shanghai' })
  const yesterday = addLocalDays(todayText(config), -1)
  const relative = `outings/${yesterday}-old-trip.md`
  writeFileSync(join(home, relative), [
    '---',
    'id: outing:old-trip',
    `date: ${yesterday}`,
    'keyword: 旧书修复',
    '---',
    '',
    '正文',
    '',
  ].join('\n'))
  return { home, config, relative }
}

test('清理只删除有 verified 消费证据的原文；旧账本条目保留', () => {
  {
    const { home, config } = world()
    const ledger = { version: 1, materials: {} }
    // 旧版本账本：没有 verified 标记，无法确认素材真的进过请求。
    markConsumed(ledger, 'outing:old-trip', 'diary/2026-12-06.md', { runId: 'legacy' })
    writeConsumption(config, ledger)
    assert.equal(cleanupOutings(config), 0)
    assert.ok(existsSync(join(home, 'outings', `${addLocalDays(todayText(config), -1)}-old-trip.md`)))
  }
  {
    const { home, config } = world()
    const ledger = { version: 1, materials: {} }
    markConsumed(ledger, 'outing:old-trip', 'diary/2026-12-06.md', {
      runId: 'run-1',
      step: 'diary',
      verified: true,
    })
    writeConsumption(config, ledger)
    assert.equal(readConsumption(config).materials['outing:old-trip'].artifacts['diary/2026-12-06.md'].verified, true)
    assert.equal(cleanupOutings(config), 1)
    assert.equal(existsSync(join(home, 'outings', `${addLocalDays(todayText(config), -1)}-old-trip.md`)), false)
  }
})
