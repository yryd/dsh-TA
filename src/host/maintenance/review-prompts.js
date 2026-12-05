/**
 * 回顾提示词包：12 个可编辑条目的注册表、覆盖存储、revision 与历史。
 *
 * 设计约束：
 * - 代码默认值 = 0.5 的原文；文件不存在 = 用默认值。
 * - 系统提示 = 可编辑文本 + 只读输出契约；契约始终追加，编辑不能破坏 JSON 输出。
 * - 目标规则 = 覆盖 criteria / context；文件结构、长度上限、占位符仍由代码固定。
 * - 保存写覆盖文件；恢复默认删除覆盖文件；每次保存/删除把可编辑文本存入历史。
 * - 所有路径经 withinHome；id 只允许注册表里的固定值。
 */

import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { readTextIfExists, sha256Revision, withinHome, writeAtomic } from '../storage/index.js'
import { SettingsError, badRequest, conflict } from '../settings/errors.js'
import {
  DIARY_SYSTEM_CONTRACT,
  DIARY_SYSTEM_EDITABLE,
  EMOTION_SYSTEM_CONTRACT,
  EMOTION_SYSTEM_EDITABLE,
  JUDGMENT_SYSTEM_CONTRACT,
  JUDGMENT_SYSTEM_EDITABLE,
  TARGET_SPECS,
  WRITING_SYSTEM_CONTRACT,
  WRITING_SYSTEM_EDITABLE,
  diaryPrompt,
  judgmentPrompt,
  writingPrompt,
} from './prompts.js'

export const REVIEW_PROMPT_ROOT = 'prompts/review'
export const REVIEW_PROMPT_HISTORY_ROOT = 'prompts/review/.history'
export const REVIEW_PROMPT_MAX_CHARS = 20_000
export const REVIEW_PROMPT_HISTORY_LIMIT = 20

export const REVIEW_PROMPT_GROUPS = [
  {
    id: 'system',
    title: '系统提示',
    description: '决定回顾时怎么判断、怎么写；输出格式由程序固定。',
  },
  {
    id: 'target',
    title: '目标规则',
    description: '决定每个目标文件在什么情况下更新、写作时参考什么；文件结构由程序固定。',
  },
]

const JSON_DECISION_CONTRACT = [
  '判断阶段必须只输出 JSON：',
  '{"decision":"NO_UPDATE|DECAY_UPDATE|UPDATE","reason":"...","changes":["..."],"decay":["..."]}',
  '更新标准只影响取舍，不改变输出结构。',
].join('\n')

const DIARY_CRITERIA_CONTRACT = '日记没有独立判断阶段，也不是 JSON 输出；更新标准只影响是否写、写什么，不改变输出形态。'

function contextContract(spec) {
  if (!spec.template) {
    return '日记没有固定文件结构；只在有当天素材时写，不要求提炼成长，不编造。'
  }
  return [
    '写作阶段仍按固定文件结构输出，标题不可改：',
    ...spec.headings,
    `篇幅上限 ${spec.cap} 字。`,
  ].join('\n')
}

const SYSTEM_ENTRIES = [
  {
    id: 'system.judgment',
    group: 'system',
    title: '判断系统提示',
    description: '两段式更新的判断阶段使用的系统提示。',
    defaultText: JUDGMENT_SYSTEM_EDITABLE,
    contract: JUDGMENT_SYSTEM_CONTRACT,
  },
  {
    id: 'system.writing',
    group: 'system',
    title: '写作系统提示',
    description: '两段式更新的写作阶段使用的系统提示。',
    defaultText: WRITING_SYSTEM_EDITABLE,
    contract: WRITING_SYSTEM_CONTRACT,
  },
  {
    id: 'system.emotion',
    group: 'system',
    title: '情绪系统提示',
    description: '整合当天情绪评价时使用的系统提示。',
    defaultText: EMOTION_SYSTEM_EDITABLE,
    contract: EMOTION_SYSTEM_CONTRACT,
  },
  {
    id: 'system.diary',
    group: 'system',
    title: '日记系统提示',
    description: '写当天日记时使用的系统提示。',
    defaultText: DIARY_SYSTEM_EDITABLE,
    contract: DIARY_SYSTEM_CONTRACT,
  },
]

const TARGET_META = [
  { key: 'recent', label: '最近记着的事' },
  { key: 'self', label: '对自己的理解' },
  { key: 'user', label: '对对方的认识' },
  { key: 'diary', label: '日记' },
]

function targetEntries() {
  const entries = []
  for (const meta of TARGET_META) {
    const spec = TARGET_SPECS[meta.key]
    entries.push({
      id: `target.${meta.key}.criteria`,
      group: 'target',
      title: `${meta.label} · 更新标准`,
      description: `判断 ${meta.label} 是否需要更新时使用的标准。`,
      defaultText: spec.criteria,
      contract: meta.key === 'diary' ? DIARY_CRITERIA_CONTRACT : JSON_DECISION_CONTRACT,
      previewText: text => (meta.key === 'diary'
        ? diaryPrompt({
            soul: '（SOUL）',
            mood: { label: '平静', energy: 0.6, attention: 0.6 },
            materialsText: '（当天的材料）',
            recent: '（RECENT-MEMORY）',
            date: '2026-12-05',
            criteria: text,
            context: TARGET_SPECS.diary.context,
          })
        : judgmentPrompt({
            spec: { ...spec, criteria: text, soulValue: '（SOUL 价值段）' },
            current: '（当前版本）',
            materialsText: '（候选素材）',
          })),
    })
    entries.push({
      id: `target.${meta.key}.context`,
      group: 'target',
      title: `${meta.label} · 写作上下文`,
      description: `写 ${meta.label} 时参考什么、不写成什么。`,
      defaultText: spec.context,
      contract: contextContract(spec),
      previewText: text => (meta.key === 'diary'
        ? diaryPrompt({
            soul: '（SOUL）',
            mood: { label: '平静', energy: 0.6, attention: 0.6 },
            materialsText: '（当天的材料）',
            recent: '（RECENT-MEMORY）',
            date: '2026-12-05',
            criteria: TARGET_SPECS.diary.criteria,
            context: text,
          })
        : writingPrompt({
            spec,
            current: '（当前版本）',
            decision: { decision: 'UPDATE', reason: '（原因）', changes: ['（变化）'], decay: [] },
            context: text,
          })),
    })
  }
  return entries
}

const ENTRIES = [...SYSTEM_ENTRIES, ...targetEntries()]
const ENTRY_BY_ID = new Map(ENTRIES.map(entry => [entry.id, entry]))

export const REVIEW_PROMPT_IDS = ENTRIES.map(entry => entry.id)

function isSystemEntry(entry) {
  return entry.group === 'system'
}

function effectiveText(entry, text) {
  return isSystemEntry(entry) ? `${text}\n${entry.contract}` : text
}

function previewTemplate(entry) {
  if (isSystemEntry(entry)) return `{{editable}}\n${entry.contract}`
  return entry.previewText('{{editable}}')
}

function invalid(code, message) {
  throw badRequest(code, message)
}

function notFound() {
  throw new SettingsError(404, 'PROMPT_NOT_FOUND', '没有这个回顾提示词条目')
}

function requireEntry(id) {
  const entry = ENTRY_BY_ID.get(String(id ?? ''))
  if (!entry) notFound()
  return entry
}

function homeOf(config) {
  return typeof config?.taHome === 'string' ? config.taHome : ''
}

export function reviewPromptHomeReady(config) {
  const home = homeOf(config)
  if (!home) return false
  try {
    return statSync(home).isDirectory()
  } catch {
    return false
  }
}

function requireWritableHome(config) {
  if (!homeOf(config)) invalid('HOME_INVALID', 'TA 的家尚未配置')
  if (!reviewPromptHomeReady(config)) invalid('HOME_NOT_INITIALIZED', '先创建 TA 的家，再修改回顾提示词')
}

function overridePath(config, id) {
  try {
    return withinHome(`${REVIEW_PROMPT_ROOT}/${id}.md`, config)
  } catch {
    throw invalid('PROMPT_PATH_INVALID', '回顾提示词路径不合法')
  }
}

function historyDir(config, id) {
  try {
    return withinHome(`${REVIEW_PROMPT_HISTORY_ROOT}/${id}`, config)
  } catch {
    throw invalid('PROMPT_PATH_INVALID', '回顾提示词历史路径不合法')
  }
}

function readOverride(config, entry) {
  if (!reviewPromptHomeReady(config)) return null
  const target = overridePath(config, entry.id)
  const text = readTextIfExists(target)
  if (typeof text !== 'string' || text.trim().length === 0) return null
  let updatedAt = null
  try {
    updatedAt = statSync(target).mtime.toISOString()
  } catch {
    updatedAt = null
  }
  return { text, updatedAt }
}

function entryRecord(entry, override) {
  const text = override?.text ?? entry.defaultText
  const effective = effectiveText(entry, text)
  return {
    id: entry.id,
    group: entry.group,
    title: entry.title,
    description: entry.description,
    text,
    defaultText: entry.defaultText,
    contract: entry.contract,
    previewTemplate: previewTemplate(entry),
    isCustom: Boolean(override),
    revision: sha256Revision(effective),
    updatedAt: override?.updatedAt ?? null,
    maxChars: REVIEW_PROMPT_MAX_CHARS,
    chars: text.length,
  }
}

function readEntryRecord(config, entry) {
  return entryRecord(entry, readOverride(config, entry))
}

function packRevision(records) {
  return sha256Revision(records.map(record => `${record.id}:${record.revision}`).join('\n'))
}

/** 列表：注册表元数据 + 当前生效状态，不含完整拼装结果。 */
export function listReviewPrompts(config) {
  const records = ENTRIES.map(entry => readEntryRecord(config, entry))
  return {
    homeReady: reviewPromptHomeReady(config),
    maxChars: REVIEW_PROMPT_MAX_CHARS,
    historyLimit: REVIEW_PROMPT_HISTORY_LIMIT,
    revision: packRevision(records),
    groups: REVIEW_PROMPT_GROUPS,
    items: records,
  }
}

export function readReviewPrompt(config, id) {
  return readEntryRecord(config, requireEntry(id))
}

/**
 * 每次回顾开始时解析整包：
 * - systems：四个系统提示（已追加只读契约）
 * - specs：四个目标规格（criteria/context 已覆盖默认值）
 */
export function readReviewPromptPack(config) {
  const records = Object.fromEntries(ENTRIES.map(entry => [entry.id, readEntryRecord(config, entry)]))
  const systems = {}
  for (const entry of SYSTEM_ENTRIES) {
    const key = entry.id.slice('system.'.length)
    systems[key] = effectiveText(entry, records[entry.id].text)
  }
  const specs = {}
  for (const meta of TARGET_META) {
    const spec = TARGET_SPECS[meta.key]
    specs[meta.key] = {
      ...spec,
      criteria: records[`target.${meta.key}.criteria`].text,
      context: records[`target.${meta.key}.context`].text,
    }
  }
  const overrides = ENTRIES.filter(entry => records[entry.id].isCustom).map(entry => entry.id)
  return {
    homeReady: reviewPromptHomeReady(config),
    revision: packRevision(Object.values(records)),
    overrides,
    records,
    systems,
    specs,
  }
}

function validateText(value) {
  if (typeof value !== 'string') invalid('PROMPT_INVALID', '提示词内容必须是文本')
  if (value.trim().length === 0) invalid('PROMPT_INVALID', '提示词不能为空')
  if (value.length > REVIEW_PROMPT_MAX_CHARS) {
    invalid('PROMPT_TOO_LARGE', `提示词最多 ${REVIEW_PROMPT_MAX_CHARS} 字，请压缩后再保存`)
  }
  return value
}

function archive(config, entry, text) {
  if (typeof text !== 'string' || text.trim().length === 0) return
  const directory = historyDir(config, entry.id)
  mkdirSync(directory, { recursive: true })
  const digest = sha256Revision(effectiveText(entry, text)).slice('sha256:'.length)
  let stamp = Date.now()
  try {
    const stamps = readdirSync(directory)
      .map(name => Number.parseInt(name, 10))
      .filter(value => Number.isSafeInteger(value))
    const latest = stamps.length > 0 ? Math.max(...stamps) : 0
    if (stamp <= latest) stamp = latest + 1
  } catch {
    /* 目录刚创建时没有历史 */
  }
  let target = resolve(directory, `${stamp}-${digest}.md`)
  while (readTextIfExists(target) !== undefined) {
    stamp += 1
    target = resolve(directory, `${stamp}-${digest}.md`)
  }
  writeAtomic(target, text)
  const names = readdirSync(directory)
    .filter(name => /^\d+-[0-9a-f]+\.md$/.test(name))
    .sort((left, right) => Number.parseInt(right, 10) - Number.parseInt(left, 10))
  for (const name of names.slice(REVIEW_PROMPT_HISTORY_LIMIT)) {
    try {
      unlinkSync(resolve(directory, name))
    } catch {
      /* 清理失败留给下次 */
    }
  }
}

function requireRevision(value) {
  if (typeof value !== 'string' || value.length === 0) {
    invalid('PROMPT_REVISION_REQUIRED', '缺少版本号，请刷新后重试')
  }
  return value
}

/** 保存覆盖文件；revision 不匹配返回 409。 */
export function writeReviewPrompt(config, id, input) {
  const entry = requireEntry(id)
  requireWritableHome(config)
  const text = validateText(input?.text)
  const revision = requireRevision(input?.revision)
  const current = readEntryRecord(config, entry)
  if (revision !== current.revision) {
    throw conflict('PROMPT_CONFLICT', '这个条目已被其他会话修改，请刷新后重试')
  }
  const target = overridePath(config, entry.id)
  if (current.isCustom && current.text === text) return current
  archive(config, entry, text)
  writeAtomic(target, text)
  return readEntryRecord(config, entry)
}

/** 恢复默认：先归档当前自定义文本，再删除覆盖文件。 */
export function resetReviewPrompt(config, id) {
  const entry = requireEntry(id)
  requireWritableHome(config)
  const current = readEntryRecord(config, entry)
  if (!current.isCustom) return current
  archive(config, entry, current.text)
  try {
    unlinkSync(overridePath(config, entry.id))
  } catch (error) {
    // 已被其他会话删除时按默认返回；其他失败不能假装恢复成功。
    if (error?.code !== 'ENOENT') throw error
  }
  return readEntryRecord(config, entry)
}

/** 历史：按时间倒序，最多 20 条，带可载入草稿的文本。 */
export function readReviewPromptHistory(config, id) {
  const entry = requireEntry(id)
  if (!reviewPromptHomeReady(config)) {
    return { id: entry.id, limit: REVIEW_PROMPT_HISTORY_LIMIT, items: [] }
  }
  const directory = historyDir(config, entry.id)
  let names = []
  try {
    names = readdirSync(directory).filter(name => /^\d+-[0-9a-f]+\.md$/.test(name))
  } catch {
    return { id: entry.id, limit: REVIEW_PROMPT_HISTORY_LIMIT, items: [] }
  }
  names.sort((left, right) => Number.parseInt(right, 10) - Number.parseInt(left, 10))
  const items = []
  for (const name of names.slice(0, REVIEW_PROMPT_HISTORY_LIMIT)) {
    const text = readTextIfExists(resolve(directory, name))
    if (typeof text !== 'string') continue
    const [stampText, digest] = name.replace(/\.md$/, '').split('-', 2)
    const savedAtMs = Number.parseInt(stampText, 10)
    items.push({
      revision: `sha256:${digest}`,
      savedAt: Number.isFinite(savedAtMs) ? new Date(savedAtMs).toISOString() : null,
      chars: text.length,
      text,
    })
  }
  return { id: entry.id, limit: REVIEW_PROMPT_HISTORY_LIMIT, items }
}
