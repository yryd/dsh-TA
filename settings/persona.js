/**
 * 人设读写：只允许 SOUL.md / USER.md，全部经 withinHome。
 *
 * 设计要点：
 * - revision = sha256:<hex>，对 UTF-8 内容计算；文件不存在按空串。
 * - 写入前校验 revision，防止两个设置页互相覆盖（409 PERSONA_CONFLICT）。
 * - 超过建议预算只返回 warnings，不截断；超过硬上限（PERSONA_MAX_CHARS）返回 400。
 * - 写入串行化，单个文件写入使用 storage.writeAtomic。
 */

import { statSync } from 'node:fs'
import { readTextIfExists, sha256Revision, withinHome, writeAtomic } from '../storage.js'
import { PERSONA_BUDGETS, PERSONA_MAX_CHARS } from './defaults.js'
import { badRequest, conflict } from './errors.js'

/** 字段名与 identity.js 注入时使用的标题保持一致，预览才能反映真实注入内容。 */
const PERSONA_FILES = {
  soul: { file: 'SOUL.md', title: '# 你是谁' },
  user: { file: 'USER.md', title: '# 关于Ta' },
}

/** 模块内写入队列：同一进程内的多次保存按调用顺序执行。 */
let writeTail = Promise.resolve()

function enqueueWrite(task) {
  const run = writeTail.then(task)
  // 队列自身永远保持 resolved，某次保存失败不会卡死后续保存。
  writeTail = run.catch(() => undefined)
  return run
}

function requireHome(config) {
  const home = config?.taHome
  if (typeof home !== 'string' || home.length === 0) {
    throw badRequest('HOME_INVALID', 'TA 的家尚未配置')
  }
}

/** 先有家，再有人设；否则 writeAtomic 会隐式创建目录。 */
function requireExistingHome(config) {
  requireHome(config)
  try {
    if (statSync(config.taHome).isDirectory()) return
  } catch {
    /* fall through */
  }
  throw badRequest('HOME_NOT_INITIALIZED', '先创建 TA 的家，再保存人设')
}

/** withinHome 的路径越界错误统一转成可读的 400 文案。 */
function personaPath(config, key) {
  try {
    return withinHome(PERSONA_FILES[key].file, config)
  } catch {
    throw badRequest('PERSONA_PATH_INVALID', '人设文件不在 TA 的家内，已拒绝访问')
  }
}

function readPersonaText(config, key) {
  const text = readTextIfExists(personaPath(config, key))
  return typeof text === 'string' ? text : ''
}

/** 超出建议预算的提示；只提示，不修改、不截断内容。 */
function budgetWarnings(soul, user) {
  const warnings = []
  if (soul.length > PERSONA_BUDGETS.soul) {
    warnings.push(`SOUL.md 已有 ${soul.length} 字，超过建议预算 ${PERSONA_BUDGETS.soul} 字，超出部分不会注入`)
  }
  if (user.length > PERSONA_BUDGETS.user) {
    warnings.push(`USER.md 已有 ${user.length} 字，超过建议预算 ${PERSONA_BUDGETS.user} 字，超出部分不会注入`)
  }
  return warnings
}

function personaRecord(soul, user) {
  return {
    soul,
    user,
    soulRevision: sha256Revision(soul),
    userRevision: sha256Revision(user),
    budgets: { soul: PERSONA_BUDGETS.soul, user: PERSONA_BUDGETS.user },
    warnings: budgetWarnings(soul, user),
  }
}

function requireInputText(value, label) {
  if (typeof value !== 'string') {
    throw badRequest('PERSONA_INVALID', `${label} 内容必须是文本`)
  }
  return value
}

function requireRevision(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw badRequest('PERSONA_INVALID', `缺少 ${label} 的版本号，请刷新后重试`)
  }
  return value
}

function assertWithinMaxChars(label, text, max) {
  if (text.length > max) {
    throw badRequest('PERSONA_TOO_LARGE', `${label} 最多 ${max} 字，请压缩后再保存`)
  }
}

function personaConflict() {
  return conflict('PERSONA_CONFLICT', '文件已被其他会话修改，请刷新后重试')
}

/** 预览注入文本时的截断规则，与 identity.js 的 truncate 完全一致。 */
function truncateForInjection(text, cap) {
  const trimmed = text.trim()
  if (trimmed.length <= cap) return { text: trimmed, truncated: false }
  return { text: `${trimmed.slice(0, cap)}\n…（已截断）`, truncated: true }
}

/** 读取两个当前人设文件，返回内容、revision、预算与超预算警告。 */
export function readPersona(config) {
  requireHome(config)
  const soul = readPersonaText(config, 'soul')
  const user = readPersonaText(config, 'user')
  return personaRecord(soul, user)
}

/**
 * 保存人设。
 * input: { soul, user, soulRevision, userRevision }
 * revision 与磁盘当前内容不一致时抛 409 PERSONA_CONFLICT。
 */
export function writePersona(config, input) {
  return enqueueWrite(async () => {
    requireExistingHome(config)
    const soul = requireInputText(input?.soul, 'SOUL.md')
    const user = requireInputText(input?.user, 'USER.md')
    const soulRevision = requireRevision(input?.soulRevision, 'SOUL.md')
    const userRevision = requireRevision(input?.userRevision, 'USER.md')
    assertWithinMaxChars('SOUL.md', soul, PERSONA_MAX_CHARS.soul)
    assertWithinMaxChars('USER.md', user, PERSONA_MAX_CHARS.user)

    const currentSoul = readPersonaText(config, 'soul')
    const currentUser = readPersonaText(config, 'user')
    if (soulRevision !== sha256Revision(currentSoul)) throw personaConflict()
    if (userRevision !== sha256Revision(currentUser)) throw personaConflict()

    writeAtomic(personaPath(config, 'soul'), soul)
    writeAtomic(personaPath(config, 'user'), user)
    return personaRecord(soul, user)
  })
}

/**
 * 单字段保存：input { field: 'soul'|'user', content, revision }。
 * 两个编辑器独立保存时，只更新对应文件和 revision。
 */
export function writePersonaField(config, input) {
  return enqueueWrite(async () => {
    requireExistingHome(config)
    const field = input?.field
    if (field !== 'soul' && field !== 'user') {
      throw badRequest('PERSONA_INVALID', 'field 必须是 soul 或 user')
    }
    const label = field === 'soul' ? 'SOUL.md' : 'USER.md'
    const content = requireInputText(input?.content, label)
    const revision = requireRevision(input?.revision, label)
    assertWithinMaxChars(label, content, PERSONA_MAX_CHARS[field])

    const current = readPersonaText(config, field)
    if (revision !== sha256Revision(current)) throw personaConflict()

    writeAtomic(personaPath(config, field), content)
    return {
      field,
      content,
      revision: sha256Revision(content),
      budgets: { soul: PERSONA_BUDGETS.soul, user: PERSONA_BUDGETS.user },
      warnings: budgetWarnings(field === 'soul' ? content : '', field === 'user' ? content : ''),
    }
  })
}

/**
 * 保存前预览实际会注入的内容。
 * input 为编辑中的草稿 { soul, user }；缺省字段回退到磁盘当前内容。
 * 返回 { text, truncated: { soul, user } }；超硬上限同样抛 400。
 */
export function personaPreview(config, input) {
  requireHome(config)
  const soul = typeof input?.soul === 'string' ? input.soul : readPersonaText(config, 'soul')
  const user = typeof input?.user === 'string' ? input.user : readPersonaText(config, 'user')
  assertWithinMaxChars('SOUL.md', soul, PERSONA_MAX_CHARS.soul)
  assertWithinMaxChars('USER.md', user, PERSONA_MAX_CHARS.user)

  const soulPart = truncateForInjection(soul, PERSONA_BUDGETS.soul)
  const userPart = truncateForInjection(user, PERSONA_BUDGETS.user)
  const parts = []
  if (soulPart.text) parts.push(`${PERSONA_FILES.soul.title}\n${soulPart.text}`)
  if (userPart.text) parts.push(`${PERSONA_FILES.user.title}\n${userPart.text}`)
  return {
    text: parts.join('\n\n'),
    truncated: { soul: soulPart.truncated, user: userPart.truncated },
  }
}
