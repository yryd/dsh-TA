import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { personaPreview, readPersona, writePersona, writePersonaField } from '../settings/persona.js'
import { PERSONA_BUDGETS, PERSONA_MAX_CHARS } from '../settings/defaults.js'
import { sha256Revision } from '../storage.js'

/** 每个用例一个临时 TA 家，绝不读取真实 ~/TATA。 */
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
    // 只读不能创建家目录。
    assert.equal(existsSync(config.taHome), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('空内容允许保存，之后可以凭新 revision 继续保存', async t => {
  const { home, config } = fixture(t)
  const empty = readPersona(config)
  const savedEmpty = await writePersona(config, { soul: '', soulRevision: empty.revision })
  assert.equal(savedEmpty.soul, '')
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '')
  assert.match(savedEmpty.revision, /^sha256:[0-9a-f]{64}$/)

  const saved = await writePersona(config, { soul: '我是 TA。', soulRevision: savedEmpty.revision })
  assert.equal(saved.soul, '我是 TA。')
  assert.equal(saved.revision, sha256Revision('我是 TA。'))
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '我是 TA。')
})

test('revision 不匹配时返回 409 PERSONA_CONFLICT 且不覆盖文件', async t => {
  const { home, config } = fixture(t)
  const initial = readPersona(config)
  await writePersona(config, { soul: '第一版', soulRevision: initial.revision })
  await assert.rejects(
    writePersona(config, { soul: '第二版', soulRevision: initial.revision }),
    expectStatusError(409, 'PERSONA_CONFLICT'),
  )
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '第一版')
})

test('旧 {soul,user} 请求返回 400，不再写根 USER.md', async t => {
  const { home, config } = fixture(t)
  await assert.rejects(
    writePersona(config, {
      soul: 'x', user: 'y', soulRevision: 'r', userRevision: 'r',
    }),
    expectStatusError(400, 'PERSONA_FIELD_INVALID'),
  )
  await assert.rejects(
    writePersona(config, { soul: 1, soulRevision: 'r' }),
    expectStatusError(400, 'PERSONA_INVALID'),
  )
  assert.equal(existsSync(join(home, 'SOUL.md')), false)
  assert.equal(existsSync(join(home, 'USER.md')), false)
})

test('并发保存按队列串行：先到的成功，后到的 revision 冲突', async t => {
  const { home, config } = fixture(t)
  const initial = readPersona(config)
  const input = version => ({ soul: `版本-${version}`, soulRevision: initial.revision })
  const [first, second] = await Promise.allSettled([
    writePersona(config, input('A')),
    writePersona(config, input('B')),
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
  const saved = await writePersona(config, { soul, soulRevision: initial.revision })
  assert.equal(saved.warnings.length, 1)
  assert.match(saved.warnings[0], /SOUL\.md/)
  assert.match(saved.warnings[0], new RegExp(String(PERSONA_BUDGETS.soul)))
  // 不静默截断：磁盘上仍是完整内容。
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8').length, soul.length)
  assert.equal(readPersona(config).warnings.length, 1)
})

test('超过 PERSONA_MAX_CHARS 返回 400，预览也拒绝', async t => {
  const { config } = fixture(t)
  const initial = readPersona(config)
  await assert.rejects(
    writePersona(config, { soul: 'a'.repeat(PERSONA_MAX_CHARS.soul + 1), soulRevision: initial.revision }),
    expectStatusError(400, 'PERSONA_TOO_LARGE'),
  )
  assert.throws(
    () => personaPreview(config, { soul: 'b'.repeat(PERSONA_MAX_CHARS.soul + 1) }),
    expectStatusError(400, 'PERSONA_TOO_LARGE'),
  )
})

test('SOUL.md 指向家目录外时只读为空、写入被拒绝', async t => {
  const { root, home, config } = fixture(t)
  const outside = join(root, 'outside.md')
  writeFileSync(outside, '外部秘密')
  symlinkSync(outside, join(home, 'SOUL.md'))
  assert.throws(() => readPersona(config), expectStatusError(400, 'PERSONA_PATH_INVALID'))
  await assert.rejects(
    writePersona(config, { soul: '注入', soulRevision: sha256Revision('') }),
    expectStatusError(400, 'PERSONA_PATH_INVALID'),
  )
  assert.equal(readFileSync(outside, 'utf8'), '外部秘密')
})

test('personaPreview 按真实注入规则截断并标记 truncated', t => {
  const { config } = fixture(t)
  const longSoul = '甲'.repeat(PERSONA_BUDGETS.soul + 100)
  const preview = personaPreview(config, { soul: longSoul })
  assert.equal(preview.truncated.soul, true)
  assert.ok(preview.text.startsWith('# 我的人格\n'))
  assert.ok(preview.text.includes('…（已截断）'))
  assert.equal(preview.text.includes(longSoul), false)

  const short = personaPreview(config, { soul: '短人格' })
  assert.deepEqual(short, { text: '# 我的人格\n短人格', truncated: { soul: false } })

  // 草稿缺省时回退到磁盘当前内容；空文件时预览为空。
  assert.deepEqual(personaPreview(config), { text: '', truncated: { soul: false } })
})

test('writePersona 在家目录不存在时拒绝，不隐式创建目录', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-ta-persona-'))
  const config = { taHome: join(root, 'not-created') }
  try {
    await assert.rejects(
      writePersona(config, { soul: 'a', soulRevision: sha256Revision('') }),
      expectStatusError(400, 'HOME_NOT_INITIALIZED'),
    )
    assert.equal(existsSync(config.taHome), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('writePersonaField 只接受 soul 字段', async t => {
  const { config, home } = fixture(t)
  const initial = readPersona(config)
  await writePersona(config, { soul: '旧 SOUL', soulRevision: initial.revision })
  const current = readPersona(config)
  const saved = await writePersonaField(config, {
    field: 'soul',
    content: '新 SOUL',
    revision: current.revision,
  })
  assert.equal(saved.field, 'soul')
  assert.equal(saved.soul, '新 SOUL')
  assert.equal(saved.revision, sha256Revision('新 SOUL'))
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '新 SOUL')
})

test('writePersonaField revision 不匹配返回 409，非法字段返回 400', async t => {
  const { config, home } = fixture(t)
  const current = readPersona(config)
  await assert.rejects(
    writePersonaField(config, { field: 'soul', content: 'x', revision: 'sha256:bad' }),
    expectStatusError(409, 'PERSONA_CONFLICT'),
  )
  await assert.rejects(
    writePersonaField(config, { field: 'body', content: 'x', revision: current.revision }),
    expectStatusError(400, 'PERSONA_FIELD_INVALID'),
  )
  await assert.rejects(
    writePersonaField(config, { field: 'user', content: 'x', revision: current.revision }),
    expectStatusError(400, 'PERSONA_FIELD_INVALID'),
  )
  assert.equal(existsSync(join(home, 'SOUL.md')), false)
})
