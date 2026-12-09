import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertDestroyableHome, ensureHome, isSameOrInside, isTaHome, physicalPath,
  readHomeMarker, validateHomePath, validateNewHome, writeHomeMarker,
} from '../src/host/settings/home.js'
import { DEFAULT_SOUL_TEMPLATE, DEFAULT_USER_TEMPLATE, HOME_MARKER, REQUIRED_DIRS } from '../src/host/settings/defaults.js'

function temporary() {
  return mkdtempSync(join(tmpdir(), 'dsh-ta-home-'))
}

test('ensureHome creates the standard structure and marker', () => {
  const base = temporary()
  const home = join(base, 'home')
  const result = ensureHome(home)
  assert.equal(result.created, true)
  assert.equal(result.adopted, false)
  assert.equal(result.marked, true)
  assert.deepEqual(result.createdFiles.sort(), ['SOUL.md', '认识/USER.md'])
  for (const name of REQUIRED_DIRS) assert.ok(existsSync(join(home, name)), `${name} should exist`)
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), DEFAULT_SOUL_TEMPLATE)
  assert.equal(readFileSync(join(home, '认识/USER.md'), 'utf8'), DEFAULT_USER_TEMPLATE)
  // 0.4 不再创建根 USER.md。
  assert.equal(existsSync(join(home, 'USER.md')), false)
  const marker = readHomeMarker(home)
  assert.equal(marker.exists, true)
  assert.equal(marker.valid, true)
  assert.equal(isTaHome(home), true)
})

test('ensureHome adopts an existing home without overwriting files', () => {
  const base = temporary()
  const home = join(base, 'home')
  mkdirSync(home)
  mkdirSync(join(home, 'diary'))
  writeFileSync(join(home, 'SOUL.md'), '旧的人格\n')
  writeFileSync(join(home, 'USER.md'), '旧的用户档案\n')
  writeFileSync(join(home, 'diary', '2026-12-01.md'), '旧日记\n')
  const result = ensureHome(home)
  assert.equal(result.created, false)
  assert.equal(result.adopted, true)
  assert.equal(result.marked, true)
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '旧的人格\n')
  assert.equal(readFileSync(join(home, 'USER.md'), 'utf8'), '旧的用户档案\n')
  assert.equal(readFileSync(join(home, 'diary', '2026-12-01.md'), 'utf8'), '旧日记\n')
})

test('ensureHome is idempotent and keeps the original marker', () => {
  const home = join(temporary(), 'home')
  ensureHome(home)
  const first = readHomeMarker(home)
  writeFileSync(join(home, 'SOUL.md'), '改过的人格\n')
  const second = ensureHome(home)
  assert.equal(second.marked, false)
  assert.equal(readFileSync(join(home, 'SOUL.md'), 'utf8'), '改过的人格\n')
  assert.equal(readHomeMarker(home).createdAt, first.createdAt)
})

test('readHomeMarker reports damaged and missing markers', () => {
  const home = join(temporary(), 'home')
  assert.deepEqual(readHomeMarker(home), { exists: false, valid: false })
  mkdirSync(home)
  writeFileSync(join(home, HOME_MARKER), '{not json')
  assert.deepEqual(readHomeMarker(home), { exists: true, valid: false })
  writeFileSync(join(home, HOME_MARKER), JSON.stringify({ version: 99, createdAt: 'x' }))
  assert.equal(readHomeMarker(home).valid, false)
  writeHomeMarker(home)
  assert.equal(readHomeMarker(home).valid, false, 'a damaged marker must not be overwritten silently')
})

test('validateHomePath expands ~ and rejects unsafe roots', () => {
  const base = temporary()
  assert.equal(validateHomePath('~/TATA/home').path, join(process.env.HOME, 'TATA/home'))
  assert.equal(validateHomePath(join(base, 'nested', 'home')).path, join(base, 'nested', 'home'))
  for (const input of ['', '   ', 'relative/path', '/', '~', process.env.HOME]) {
    assert.throws(() => validateHomePath(input), error => error.status === 400 || error.code === 'HOME_PATH_INVALID', String(input))
  }
  const file = join(base, 'file')
  writeFileSync(file, 'x')
  assert.throws(() => validateHomePath(file), error => error.code === 'HOME_PATH_NOT_DIRECTORY')
})

test('validateNewHome rejects the old home, its children and its parents', () => {
  const base = temporary()
  const oldHome = join(base, 'old')
  ensureHome(oldHome)
  assert.throws(() => validateNewHome(oldHome, oldHome), error => error.code === 'NEW_HOME_SAME')
  assert.throws(() => validateNewHome(oldHome, join(oldHome, 'next')), error => error.code === 'NEW_HOME_INSIDE_OLD')
  assert.throws(() => validateNewHome(oldHome, base), error => error.code === 'NEW_HOME_ANCESTOR')
  const occupied = join(base, 'occupied')
  mkdirSync(occupied)
  writeFileSync(join(occupied, 'keep.txt'), 'x')
  assert.throws(() => validateNewHome(oldHome, occupied), error => error.code === 'NEW_HOME_NOT_EMPTY')
  const empty = join(base, 'empty')
  mkdirSync(empty)
  const result = validateNewHome(oldHome, empty)
  assert.equal(result.existed, true)
  const missing = validateNewHome(oldHome, join(base, 'fresh'))
  assert.equal(missing.existed, false)
})

test('physicalPath resolves an existing symlink and isSameOrInside is prefix-safe', () => {
  const base = temporary()
  const real = join(base, 'real')
  const link = join(base, 'link')
  mkdirSync(real)
  symlinkSync(real, link, 'dir')
  assert.equal(physicalPath(link), physicalPath(real))
  assert.equal(isSameOrInside(real, join(real, 'child')), true)
  assert.equal(isSameOrInside(real, join(base, 'realish')), false)
})

test('assertDestroyableHome requires a marker and refuses protected paths', () => {
  const base = temporary()
  const home = join(base, 'home')
  ensureHome(home)
  assert.equal(assertDestroyableHome(home, { extraProtected: [] }), physicalPath(home))
  assert.throws(() => assertDestroyableHome(join(base, 'unmarked'), { extraProtected: [] }), error => error.status === 400)

  const guarded = join(base, 'guarded')
  ensureHome(guarded)
  const keep = join(guarded, 'keep')
  mkdirSync(keep)
  assert.throws(
    () => assertDestroyableHome(guarded, { extraProtected: [keep] }),
    error => error.code === 'HOME_CONTAINS_PROTECTED',
  )
  assert.throws(
    () => assertDestroyableHome(guarded, { extraProtected: [guarded] }),
    error => error.code === 'HOME_PROTECTED',
  )
  assert.throws(
    () => assertDestroyableHome(guarded, { extraProtected: [join(guarded, 'keep', 'deeper')] }),
    error => error.code === 'HOME_CONTAINS_PROTECTED',
  )
})

test('assertDestroyableHome refuses a home inside the DSH profile', () => {
  const home = join(temporary(), 'home')
  ensureHome(home)
  const previous = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = join(home, 'profile')
  try {
    assert.throws(
      () => assertDestroyableHome(home, { extraProtected: [] }),
      error => error.code === 'HOME_INSIDE_DSH' || error.code === 'HOME_CONTAINS_PROTECTED',
    )
  } finally {
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previous
  }
})

test('ensureHome repairs a damaged marker beside the original file', () => {
  const home = join(temporary(), 'home')
  ensureHome(home)
  writeFileSync(join(home, HOME_MARKER), '{damaged')
  const result = ensureHome(home)
  assert.equal(result.repairedMarker, true)
  assert.equal(readHomeMarker(home).valid, true)
  const backups = readdirSync(home).filter(name => name.startsWith(`${HOME_MARKER}.broken-`))
  assert.equal(backups.length, 1)
})

test('assertDestroyableHome rejects a marked home inside a non-HOME cwd', () => {
  const base = temporary()
  const home = join(base, 'home')
  ensureHome(home)
  const previous = process.cwd()
  process.chdir(base)
  try {
    assert.throws(
      () => assertDestroyableHome(home, { extraProtected: [] }),
      error => error.code === 'HOME_INSIDE_PROTECTED',
    )
  } finally {
    process.chdir(previous)
  }
})

test('默认 SOUL 使用字面章节名，不把任务规则写进人格', () => {
  assert.match(DEFAULT_SOUL_TEMPLATE, /## 我对自己的要求/)
  assert.doesNotMatch(DEFAULT_SOUL_TEMPLATE, /我遵守的规则/)
  assert.doesNotMatch(DEFAULT_SOUL_TEMPLATE, /不越过能力边界/)
  assert.doesNotMatch(DEFAULT_SOUL_TEMPLATE, /透镜|四件套/)
})
