import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { ensureHome } from '../src/host/settings/home.js'
import { RuntimeManager } from '../src/host/runtime-manager.js'

function fakeContext() {
  return {
    agentPresets: { presetForSession: () => 'ta' },
    get: () => undefined,
    logger: { warn() {} },
  }
}

function temporaryConfig(home) {
  const raw = {
    taHome: home,
    remeEndpoint: 'http://127.0.0.1:1',
    captureInterval: 5,
    timezone: 'Asia/Shanghai',
  }
  return { raw, config: normalizeConfig(raw) }
}

test('does not create the home directory before initialization', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ta-runtime-'))
  try {
    const home = join(base, 'home')
    const { config } = temporaryConfig(home)
    const manager = new RuntimeManager({ ctx: fakeContext(), config })
    manager.start()
    assert.equal(manager.running, true)
    assert.equal(manager.captureActive, false)
    assert.equal(existsSync(home), false)
    manager.stop()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('rebind creates capture and timers for an initialized home', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ta-runtime-'))
  try {
    const home = join(base, 'home')
    ensureHome(home)
    const { config } = temporaryConfig(home)
    const manager = new RuntimeManager({ ctx: fakeContext(), config })
    manager.start()
    assert.equal(manager.captureActive, true)
    assert.equal(manager.home, home)
    assert.equal(existsSync(join(home, 'state/capture/outbox')), true)
    manager.handle({ id: 's1', header: { cwd: home } }, { type: 'turn/start', data: { turn: 1 } })
    manager.handleDispose({ id: 's1', header: { cwd: home } })
    manager.stop()
    assert.equal(manager.captureActive, false)
    manager.stop()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('rebind switches to the new home after config changes', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ta-runtime-'))
  try {
    const first = join(base, 'first')
    const second = join(base, 'second')
    ensureHome(first)
    ensureHome(second)
    const { raw, config } = temporaryConfig(first)
    const manager = new RuntimeManager({ ctx: fakeContext(), config })
    manager.start()
    assert.equal(manager.home, first)
    raw.taHome = second
    manager.rebind()
    assert.equal(manager.home, second)
    assert.equal(manager.captureActive, true)
    assert.equal(existsSync(join(second, 'state/capture/outbox')), true)
    manager.stop()
    assert.equal(manager.running, false)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('a removed home leaves an idle runtime that can start again', () => {
  const base = mkdtempSync(join(tmpdir(), 'dsh-ta-runtime-'))
  try {
    const home = join(base, 'home')
    ensureHome(home)
    const { config } = temporaryConfig(home)
    const manager = new RuntimeManager({ ctx: fakeContext(), config })
    manager.start()
    assert.equal(manager.captureActive, true)
    manager.stop()
    rmSync(home, { recursive: true, force: true })
    manager.rebind()
    assert.equal(manager.captureActive, false)
    ensureHome(home)
    manager.rebind()
    assert.equal(manager.captureActive, true)
    manager.stop()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('missing home does not create an official maintenance task', async () => {
  const home = join(tmpdir(), `ta-missing-${Date.now()}`)
  let created = 0
  const schedule = {
    async catalog() { return [] },
    async create() { created += 1; return { id: 's1' } },
    async edit() { return { deleted: true } },
  }
  const ctx = {
    agentPresets: { presetForSession: () => 'ta' },
    get: name => name === 'schedule' ? schedule : undefined,
    logger: { warn() {} },
  }
  const manager = new RuntimeManager({ ctx, config: temporaryConfig(home), logger: ctx.logger })
  try {
    manager.start()
    manager.attachSchedule()
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(created, 0)
  } finally {
    manager.stop()
  }
})
