import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readPersona, writePersonaField } from '../src/host/settings/persona.js'
import {
  DEFAULT_SOUL_TEMPLATE,
  PERSONA_BUDGETS,
  PERSONA_MAX_CHARS,
} from '../src/host/settings/defaults.js'
import { sha256Revision } from '../src/host/storage/index.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-persona-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  mkdirSync(home, { recursive: true })
  return { root, home, config: { taHome: home } }
}

function expectStatusError(status, code) {
  return error => {
    assert.equal(error?.status, status)
    if (code) assert.equal(error?.code, code)
    return true
  }
}

test('SOUL.md 不存在时按空串返回，revision 为 sha256 空串', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-persona-'))
  const config = { taHome: join(root, 'not-created') }
  try {
    const record = readPersona(config)
    assert.equal(record.field, 'soul')
    assert.equal(record.soul, '')
    assert.equal(record.revision, sha256Revision(''))
    assert.equal(record.budget, PERSONA_BUDGETS.soul)
    assert.deepEqual(record.warnings, [])
    assert.equal(existsSync(config.taHome), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('新家默认 SOUL 自带即时消息与表情章节', () => {
  assert.match(DEFAULT_SOUL_TEMPLATE, /^## 在即时消息里$/m)
  assert.match(DEFAULT_SOUL_TEMPLATE, /^## 表情$/m)
  assert.match(DEFAULT_SOUL_TEMPLATE, /回复更短/)
  assert.match(DEFAULT_SOUL_TEMPLATE, /不拿表情代替实质回答/)
})

test('空内容允许保存，之后可以凭新 revision 继续保存', async t => {
  const { home, config } = fixture(t)
  const empty = readPersona(config)
  const savedEmpty = await writePersonaField(config, { field: 'soul', content: '', revision: empty.revision })
  assert.equal(savedEmpty.soul, '')
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '')
  assert.match(savedEmpty.revision, /^sha256:[0-9a-f]{64}$/)

  const saved = await writePersonaField(config, { field: 'soul', content: '我是 TA。', revision: savedEmpty.revision })
  assert.equal(saved.soul, '我是 TA。')
  assert.equal(saved.revision, sha256Revision('我是 TA。'))
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '我是 TA。')
})

test('revision 不匹配时返回 409 PERSONA_CONFLICT 且不覆盖文件', async t => {
  const { home, config } = fixture(t)
  const initial = readPersona(config)
  await writePersonaField(config, { field: 'soul', content: '第一版', revision: initial.revision })
  await assert.rejects(
    writePersonaField(config, { field: 'soul', content: '第二版', revision: initial.revision }),
    expectStatusError(409, 'PERSONA_CONFLICT'),
  )
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '第一版')
})

test('并发保存按队列串行：先到的成功，后到的 revision 冲突', async t => {
  const { home, config } = fixture(t)
  const initial = readPersona(config)
  const input = version => ({ field: 'soul', content: `版本-${version}`, revision: initial.revision })
  const [first, second] = await Promise.allSettled([
    writePersonaField(config, input('A')),
    writePersonaField(config, input('B')),
  ])
  assert.equal(first.status, 'fulfilled')
  assert.equal(second.status, 'rejected')
  assert.equal(second.reason?.code, 'PERSONA_CONFLICT')
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '版本-A')
})

test('超过预算返回 warnings 但不截断内容', async t => {
  const { home, config } = fixture(t)
  const initial = readPersona(config)
  const soul = 'a'.repeat(PERSONA_BUDGETS.soul + 500)
  const saved = await writePersonaField(config, { field: 'soul', content: soul, revision: initial.revision })
  assert.equal(saved.warnings.length, 1)
  assert.match(saved.warnings[0], /SOUL\.md/)
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8').length, soul.length)
  assert.equal(readPersona(config).warnings.length, 1)
})

test('超过 PERSONA_MAX_CHARS 返回 400', async t => {
  const { config } = fixture(t)
  const initial = readPersona(config)
  await assert.rejects(
    writePersonaField(config, {
      field: 'soul',
      content: 'a'.repeat(PERSONA_MAX_CHARS.soul + 1),
      revision: initial.revision,
    }),
    expectStatusError(400, 'PERSONA_TOO_LARGE'),
  )
})

test('SOUL.md 指向家目录外时只读、写入被拒绝', async t => {
  const { root, home, config } = fixture(t)
  const outside = join(root, 'outside.md')
  writeFileSync(outside, '外部秘密')
  symlinkSync(outside, join(home, 'SOUL.md'))
  assert.throws(() => readPersona(config), expectStatusError(400, 'PERSONA_PATH_INVALID'))
  await assert.rejects(
    writePersonaField(config, { field: 'soul', content: '注入', revision: sha256Revision('') }),
    expectStatusError(400, 'PERSONA_PATH_INVALID'),
  )
  assert.equal(readFileSync(outside, 'utf8'), '外部秘密')
})

test('家目录不存在时拒绝保存，不隐式创建目录', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-persona-'))
  const config = { taHome: join(root, 'not-created') }
  try {
    await assert.rejects(
      writePersonaField(config, { field: 'soul', content: 'a', revision: sha256Revision('') }),
      expectStatusError(400, 'HOME_NOT_INITIALIZED'),
    )
    assert.equal(existsSync(config.taHome), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('writePersonaField revision 不匹配返回 409，非法字段返回 400', async t => {
  const { config } = fixture(t)
  const current = readPersona(config)
  await assert.rejects(
    writePersonaField(config, { field: 'soul', content: 'x', revision: 'sha256:bad' }),
    expectStatusError(409, 'PERSONA_CONFLICT'),
  )
  await assert.rejects(
    writePersonaField(config, { field: 'user', content: 'x', revision: current.revision }),
    expectStatusError(400, 'PERSONA_FIELD_INVALID'),
  )
})
