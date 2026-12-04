/**
 * 人设读写：0.4 起只允许 SOUL.md。
 *
 * 认识/USER.md 由维护任务写；根 USER.md 只在迁移确认前只读注入。
 * revision = sha256:<hex>；冲突返回 409 PERSONA_CONFLICT。
 */

import { statSync } from 'node:fs'
import { readTextIfExists, sha256Revision, withinHome, writeAtomic } from '../storage.js'
import { PERSONA_BUDGETS, PERSONA_MAX_CHARS } from './defaults.js'
import { badRequest, conflict } from './errors.js'

const SOUL_FILE = 'SOUL.md'

let writeTail = Promise.resolve()

function enqueueWrite(task) {
  const run = writeTail.then(task)
  writeTail = run.catch(() => undefined)
  return run
}

function requireHome(config) {
  const home = config?.taHome
  if (typeof home !== 'string' || home.length === 0) {
    throw badRequest('HOME_INVALID', 'TA 的家尚未配置')
  }
}

function requireExistingHome(config) {
  requireHome(config)
  try {
    if (statSync(config.taHome).isDirectory()) return
  } catch {
    /* fall through */
  }
  throw badRequest('HOME_NOT_INITIALIZED', '先创建 TA 的家，再保存人设')
}

function soulPath(config) {
  try {
    return withinHome(SOUL_FILE, config)
  } catch {
    throw badRequest('PERSONA_PATH_INVALID', 'SOUL.md 不在 TA 的家内，已拒绝访问')
  }
}

function readSoul(config) {
  const text = readTextIfExists(soulPath(config))
  return typeof text === 'string' ? text : ''
}

function budgetWarnings(soul) {
  if (soul.length > PERSONA_BUDGETS.soul) {
    return [`SOUL.md 已有 ${soul.length} 字，超过建议预算 ${PERSONA_BUDGETS.soul} 字，注入时会截断`]
  }
  return []
}

function personaRecord(soul) {
  return {
    field: 'soul',
    soul,
    revision: sha256Revision(soul),
    budget: PERSONA_BUDGETS.soul,
    maxChars: PERSONA_MAX_CHARS.soul,
    warnings: budgetWarnings(soul),
  }
}

function requireText(value, label) {
  if (typeof value !== 'string') throw badRequest('PERSONA_INVALID', `${label} 内容必须是文本`)
  return value
}

function requireRevision(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw badRequest('PERSONA_INVALID', `缺少 ${label} 的版本号，请刷新后重试`)
  }
  return value
}

function assertWithinMaxChars(text) {
  if (text.length > PERSONA_MAX_CHARS.soul) {
    throw badRequest('PERSONA_TOO_LARGE', `SOUL.md 最多 ${PERSONA_MAX_CHARS.soul} 字，请压缩后再保存`)
  }
}

function personaConflict() {
  return conflict('PERSONA_CONFLICT', 'SOUL.md 已被其他会话修改，请刷新后重试')
}

/** 读取 SOUL 与 revision。 */
export function readPersona(config) {
  requireHome(config)
  return personaRecord(readSoul(config))
}

/** 单字段保存：只接受 { field:'soul', content, revision }。 */
export function writePersonaField(config, input) {
  return enqueueWrite(async () => {
    requireExistingHome(config)
    if (input?.field !== 'soul') {
      throw badRequest('PERSONA_FIELD_INVALID', '人设页只编辑 SOUL.md；field 必须是 soul')
    }
    const content = requireText(input?.content, 'SOUL.md')
    const revision = requireRevision(input?.revision, 'SOUL.md')
    assertWithinMaxChars(content)
    if (revision !== sha256Revision(readSoul(config))) throw personaConflict()
    writeAtomic(soulPath(config), content)
    return personaRecord(content)
  })
}

/** 兼容旧入口：{ soul, soulRevision }；不再接受 user。 */
export function writePersona(config, input) {
  return enqueueWrite(async () => {
    requireExistingHome(config)
    if (input && typeof input === 'object' && input.user !== undefined) {
      throw badRequest('PERSONA_FIELD_INVALID', 'USER.md 不再由设置页编辑；请使用 field:"soul"')
    }
    const content = requireText(input?.soul, 'SOUL.md')
    const revision = requireRevision(input?.soulRevision, 'SOUL.md')
    assertWithinMaxChars(content)
    if (revision !== sha256Revision(readSoul(config))) throw personaConflict()
    writeAtomic(soulPath(config), content)
    return personaRecord(content)
  })
}

/** 保存前预览实际注入的 SOUL 段。 */
export function personaPreview(config, input) {
  requireHome(config)
  const soul = typeof input?.soul === 'string' ? input.soul : readSoul(config)
  assertWithinMaxChars(soul)
  const trimmed = soul.trim()
  const cap = PERSONA_BUDGETS.soul
  const text = trimmed.length > cap ? `${trimmed.slice(0, cap)}\n…（已截断）` : trimmed
  return {
    text: text ? `# 我的人格\n${text}` : '',
    truncated: { soul: trimmed.length > cap },
  }
}
