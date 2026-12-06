/**
 * 任务卡配方：块目录、默认选择/顺序、home 覆盖与 revision。
 *
 * 每个 path 是一份有序块列表；锁定块永远选中，顺序由默认值固定。
 * 这里只存“选什么、什么顺序”，块的正文/素材仍由运行时读取。
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isTaHome } from '../settings/home.js'
import { SettingsError, badRequest, conflict } from '../settings/errors.js'
import { sha256Revision, writeAtomic } from '../storage/index.js'

export const COMPOSITION_FILE = 'state/task-compositions.json'

const CONTEXT_BLOCKS = [
  { id: 'soul', title: '人格 SOUL', role: 'system', editor: 'persona' },
  { id: 'self', title: '自我理解', role: 'system', editor: 'persona' },
  { id: 'recent', title: '短期最近记忆', role: 'system', editor: 'persona' },
  { id: 'user', title: '对对方的认识', role: 'system', editor: 'persona' },
  { id: 'address', title: '称呼', role: 'system', editor: 'persona' },
  { id: 'capability', title: '能力边界', role: 'system', locked: true },
  { id: 'memory', title: '记忆使用规则', role: 'system' },
  { id: 'corrections', title: '最近纠正', role: 'system' },
  { id: 'mood', title: '当前心情', role: 'system' },
  { id: 'tools', title: '工具说明', role: 'tools', locked: true },
]

const CONTEXT_DEFAULT = CONTEXT_BLOCKS.map(block => block.id)

const REVIEW_JUDGMENT_BLOCKS = [
  { id: 'system', title: '判断系统提示', role: 'system', locked: true, editor: 'review-prompts' },
  { id: 'current', title: '当前文件', role: 'input' },
  { id: 'materials', title: '候选素材', role: 'input' },
  { id: 'criteria', title: '更新标准', role: 'input', editor: 'review-prompts' },
  { id: 'soul', title: '人格价值参考', role: 'input' },
  { id: 'contract', title: 'JSON 输出契约', role: 'contract', locked: true },
]

const REVIEW_WRITING_BLOCKS = [
  { id: 'system', title: '写作系统提示', role: 'system', locked: true, editor: 'review-prompts' },
  { id: 'current', title: '当前文件', role: 'input' },
  { id: 'decision', title: '判断结果', role: 'input', locked: true },
  { id: 'context', title: '写作上下文', role: 'input', editor: 'review-prompts' },
  { id: 'materials', title: '动态材料', role: 'input' },
  { id: 'structure', title: '文件结构', role: 'input', locked: true },
  { id: 'contract', title: '正文输出契约', role: 'contract', locked: true },
]

const DIARY_BLOCKS = [
  { id: 'system', title: '日记系统提示', role: 'system', locked: true, editor: 'review-prompts' },
  { id: 'date', title: '日期', role: 'input' },
  { id: 'soul', title: '人格', role: 'input' },
  { id: 'mood', title: '当前心情', role: 'input' },
  { id: 'recent', title: '回顾 RECENT', role: 'input' },
  { id: 'materials', title: '当天素材', role: 'input' },
  { id: 'criteria', title: '日记更新标准', role: 'input', editor: 'review-prompts' },
  { id: 'context', title: '日记写作上下文', role: 'input', editor: 'review-prompts' },
  { id: 'contract', title: '正文输出契约', role: 'contract', locked: true },
]

const EMOTION_BLOCKS = [
  { id: 'system', title: '情绪系统提示', role: 'system', locked: true, editor: 'review-prompts' },
  { id: 'intro', title: '情绪判断前言', role: 'input', locked: true },
  { id: 'mood', title: '当前心情', role: 'input' },
  { id: 'materials', title: '情绪素材', role: 'input' },
  { id: 'contract', title: 'JSON 输出契约', role: 'contract', locked: true },
]

const SCENE_BLOCKS = [
  { id: 'data', title: '模式数据头', role: 'user', locked: true },
  { id: 'scene', title: '场景说明', role: 'user', locked: true, editor: 'outing-prompts' },
  { id: 'tools', title: '工具契约', role: 'contract', locked: true },
  { id: 'record', title: '记录写作提示', role: 'user', editor: 'outing-prompts' },
  { id: 'recordContract', title: '记录契约', role: 'contract', locked: true },
]

function defaults(blocks) {
  return blocks.map(block => block.id)
}

export const COMPOSITION_PATHS = {
  chat: {
    title: '日常会话',
    paths: [
      { path: 'chat', title: '会话上下文', blocks: CONTEXT_BLOCKS, defaultOrder: CONTEXT_DEFAULT },
      {
        path: 'chat.heartbeat',
        title: '心跳情境',
        blocks: [{ id: 'scene', title: '心跳情境', role: 'user', locked: true }],
        defaultOrder: ['scene'],
      },
      {
        path: 'chat.say',
        title: '主动消息情境',
        blocks: [{ id: 'scene', title: '主动消息情境', role: 'user', locked: true }],
        defaultOrder: ['scene'],
      },
    ],
  },
  review: {
    title: '回顾',
    paths: [
      { path: 'review.emotion', title: '情绪整理', blocks: EMOTION_BLOCKS, defaultOrder: defaults(EMOTION_BLOCKS) },
      { path: 'review.recent.judgment', title: '最近 · 判断', blocks: REVIEW_JUDGMENT_BLOCKS, defaultOrder: defaults(REVIEW_JUDGMENT_BLOCKS) },
      { path: 'review.recent.writing', title: '最近 · 写作', blocks: REVIEW_WRITING_BLOCKS, defaultOrder: defaults(REVIEW_WRITING_BLOCKS) },
      { path: 'review.self.judgment', title: '自我 · 判断', blocks: REVIEW_JUDGMENT_BLOCKS, defaultOrder: defaults(REVIEW_JUDGMENT_BLOCKS) },
      { path: 'review.self.writing', title: '自我 · 写作', blocks: REVIEW_WRITING_BLOCKS, defaultOrder: defaults(REVIEW_WRITING_BLOCKS) },
      { path: 'review.user.judgment', title: '认识 · 判断', blocks: REVIEW_JUDGMENT_BLOCKS, defaultOrder: defaults(REVIEW_JUDGMENT_BLOCKS) },
      { path: 'review.user.writing', title: '认识 · 写作', blocks: REVIEW_WRITING_BLOCKS, defaultOrder: defaults(REVIEW_WRITING_BLOCKS) },
    ],
  },
  diary: {
    title: '日记',
    paths: [
      { path: 'diary', title: '日记书写', blocks: DIARY_BLOCKS, defaultOrder: defaults(DIARY_BLOCKS) },
    ],
  },
  workspace: {
    title: '工作区调研',
    paths: [
      { path: 'workspace.context', title: '会话上下文', blocks: CONTEXT_BLOCKS, defaultOrder: CONTEXT_DEFAULT },
      { path: 'workspace.jurisdiction', title: '辖区场景', blocks: SCENE_BLOCKS, defaultOrder: defaults(SCENE_BLOCKS) },
    ],
  },
  outing: {
    title: '外出',
    paths: [
      { path: 'outing.context', title: '会话上下文', blocks: CONTEXT_BLOCKS, defaultOrder: CONTEXT_DEFAULT },
      { path: 'outing.deepen', title: '外出 · 深入', blocks: SCENE_BLOCKS, defaultOrder: defaults(SCENE_BLOCKS) },
      { path: 'outing.given', title: '外出 · 给定关键词', blocks: SCENE_BLOCKS, defaultOrder: defaults(SCENE_BLOCKS) },
      { path: 'outing.random', title: '外出 · 随机候选', blocks: SCENE_BLOCKS, defaultOrder: defaults(SCENE_BLOCKS) },
    ],
  },
}

const TASK_IDS = Object.keys(COMPOSITION_PATHS)
const PATH_BY_ID = new Map()
for (const task of Object.values(COMPOSITION_PATHS)) {
  for (const path of task.paths) PATH_BY_ID.set(path.path, path)
}

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function compositionPath(config) {
  return resolve(config.taHome, COMPOSITION_FILE)
}

export function compositionHomeReady(config) {
  const home = typeof config?.taHome === 'string' ? config.taHome : ''
  if (!home) return false
  try {
    return isTaHome(home)
  } catch {
    return false
  }
}

function readStored(config) {
  try {
    const value = JSON.parse(readFileSync(compositionPath(config), 'utf8'))
    return plainObject(value?.paths) ? value.paths : {}
  } catch {
    return {}
  }
}

function normalizePath(path, stored) {
  const submitted = Array.isArray(stored) ? stored : []
  const byId = new Map(submitted.map(item => [String(item?.id ?? ''), item]))
  const blocks = path.blocks.map((block, index) => {
    const source = byId.get(block.id)
    const locked = block.locked === true
    const enabled = locked ? true : source?.enabled !== false
    const order = locked
      ? index
      : Number.isSafeInteger(source?.order) && source.order >= 0
        ? source.order
        : index
    return {
      id: block.id,
      title: block.title,
      role: block.role,
      locked,
      enabled,
      order,
      editor: block.editor ?? null,
    }
  })
  blocks.sort((left, right) => left.order - right.order || path.defaultOrder.indexOf(left.id) - path.defaultOrder.indexOf(right.id))
  return blocks
}

function effectivePaths(config) {
  const stored = compositionHomeReady(config) ? readStored(config) : {}
  const paths = {}
  for (const [pathId, path] of PATH_BY_ID) {
    paths[pathId] = normalizePath(path, stored[pathId])
  }
  return paths
}

function revisionOf(paths) {
  return sha256Revision(JSON.stringify(paths))
}

export function readAllCompositions(config) {
  const paths = effectivePaths(config)
  return {
    homeReady: compositionHomeReady(config),
    revision: revisionOf(paths),
    paths,
  }
}

export function readTaskComposition(config, taskId) {
  const task = COMPOSITION_PATHS[String(taskId ?? '')]
  if (!task) return null
  const all = readAllCompositions(config)
  return {
    homeReady: all.homeReady,
    revision: all.revision,
    taskId,
    title: task.title,
    paths: task.paths.map(path => ({
      id: path.path,
      title: path.title,
      blocks: all.paths[path.path],
    })),
  }
}

export function readCompositionPath(config, pathId) {
  if (!PATH_BY_ID.has(String(pathId))) return null
  return readAllCompositions(config).paths[pathId]
}

function requireTask(taskId) {
  const task = COMPOSITION_PATHS[String(taskId ?? '')]
  if (!task) throw new SettingsError(404, 'TASK_NOT_FOUND', '没有这个任务')
  return task
}

function validatePaths(task, paths) {
  if (!plainObject(paths)) throw badRequest('TASK_COMPOSITION_INVALID', '配方必须是对象')
  const expected = new Set(task.paths.map(path => path.path))
  const keys = Object.keys(paths)
  if (keys.length !== expected.size || keys.some(key => !expected.has(key))) {
    throw badRequest('TASK_COMPOSITION_INVALID', '配方路径不完整或不属于这个任务')
  }
  for (const path of task.paths) {
    const list = paths[path.path]
    if (!Array.isArray(list)) throw badRequest('TASK_COMPOSITION_INVALID', '配方块必须是数组')
    const ids = new Set(list.map(item => String(item?.id ?? '')))
    if (ids.size !== list.length
      || ids.size !== path.blocks.length
      || list.some(item => !path.blocks.some(block => block.id === String(item?.id ?? '')))) {
      throw badRequest('TASK_COMPOSITION_INVALID', '配方必须完整列出任务的全部块，不能省略')
    }
  }
}

export function writeTaskComposition(config, taskId, payload, { revision } = {}) {
  const task = requireTask(taskId)
  if (!compositionHomeReady(config)) {
    throw badRequest('TASK_HOME_UNINITIALIZED', '先创建 TA 的家，再修改任务配方')
  }
  if (typeof revision !== 'string' || revision.length === 0) {
    throw badRequest('TASK_COMPOSITION_REVISION_REQUIRED', '缺少版本号，请刷新后重试')
  }
  const current = readAllCompositions(config)
  if (revision !== current.revision) {
    throw conflict('TASK_COMPOSITION_CONFLICT', '任务配方已被其他页面修改，请刷新后重试')
  }
  validatePaths(task, payload?.paths)
  const stored = readStored(config)
  for (const path of task.paths) {
    const blocks = normalizePath(path, payload.paths[path.path])
    stored[path.path] = blocks.map(block => ({ id: block.id, enabled: block.enabled, order: block.order }))
  }
  const next = effectivePathsFrom(stored)
  const nextRevision = revisionOf(next)
  writeAtomic(compositionPath(config), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    revision: nextRevision,
    paths: stored,
  }, null, 2) + '\n')
  return {
    revision: nextRevision,
    taskId,
    paths: task.paths.map(path => ({
      id: path.path,
      title: path.title,
      blocks: next[path.path],
    })),
  }
}

function effectivePathsFrom(stored) {
  const paths = {}
  for (const [pathId, path] of PATH_BY_ID) paths[pathId] = normalizePath(path, stored[pathId])
  return paths
}

export function resetTaskComposition(config, taskId, { revision } = {}) {
  const task = requireTask(taskId)
  if (!compositionHomeReady(config)) {
    throw badRequest('TASK_HOME_UNINITIALIZED', '先创建 TA 的家，再修改任务配方')
  }
  const current = readAllCompositions(config)
  if (typeof revision !== 'string' || revision.length === 0) {
    throw badRequest('TASK_COMPOSITION_REVISION_REQUIRED', '缺少版本号，请刷新后重试')
  }
  if (revision !== current.revision) {
    throw conflict('TASK_COMPOSITION_CONFLICT', '任务配方已被其他页面修改，请刷新后重试')
  }
  const stored = readStored(config)
  for (const path of task.paths) delete stored[path.path]
  const next = effectivePathsFrom(stored)
  const nextRevision = revisionOf(next)
  writeAtomic(compositionPath(config), JSON.stringify({
    version: 1,
    updatedAt: new Date().toISOString(),
    revision: nextRevision,
    paths: stored,
  }, null, 2) + '\n')
  return {
    revision: nextRevision,
    taskId,
    paths: task.paths.map(path => ({
      id: path.path,
      title: path.title,
      blocks: next[path.path],
    })),
  }
}

export function compositionBlock(config, pathId, blockId) {
  const blocks = readCompositionPath(config, pathId)
  return blocks?.find(block => block.id === blockId) ?? null
}

export const TASK_COMPOSITION_IDS = TASK_IDS
