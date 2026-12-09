/**
 * 任务完整提示词生成。
 *
 * 完整提示词必须复用运行时同一套文本生成函数；这里只负责取数据、按所选调用路径拼装、
 * 标注角色/来源，不另写一套“看起来差不多”的提示词。
 *
 * 只读边界：生成完整提示词不写 prompt layout / prompt / profile / plan / history / cursor /
 * consumption，也不调用模型。客户端可携带未保存的 blocks / profiles / prompts /
 * theme 草稿，后端只用它们拼装本次响应。
 */

import { todayText } from '../storage/index.js'
import { collectAllMaterials, formatMaterialsForPrompt } from '../maintenance/collect.js'
import { readConsumption } from '../maintenance/consumption.js'
import { readSessionCursors } from '../maintenance/cursors.js'
import { soulValueSection } from '../maintenance/prompts.js'
import { readReviewPromptPack } from '../maintenance/review-prompts.js'
import { readCore } from '../maintenance/stages.js'
import { composeOutingSceneSections, readOutingPromptPack } from '../outing/prompts.js'
import { recentOutings } from '../outing/history.js'
import { readPlan } from '../outing/plan.js'
import { imModeFor } from '../settings/im.js'
import { readMood } from '../state/index.js'
import {
  composeDiaryInput, composeEmotionInput, composeJudgmentInput,
} from './review-compose.js'
import { composeSessionSections } from './context.js'
import { composeChatScene } from '../scenes.js'
import { getTaskDefinition } from './registry.js'
import { readTaskComposition } from './composition.js'
import { getTaskRules } from './rules.js'
import {
  normalizeTaskProfile, readTaskProfile, readTaskProfiles, selectTaskMaterials,
} from './profiles.js'
import { badRequest } from '../settings/errors.js'
import { describeTaTools } from '../tools/index.js'

const CHAT_OPTIONS = [
  { id: 'user', title: '用户对话', kind: 'session' },
  { id: 'heartbeat', title: '心跳', kind: 'session' },
  { id: 'say', title: '主动消息', kind: 'session' },
]

const OUTING_ORDER = ['given', 'random', 'deepen']
const DEFAULT_STEP = { review: 'recent', outing: 'given' }

const CONTEXT_SOURCE = {
  soul: 'SOUL.md',
  self: 'self/ME.md',
  recent: 'RECENT-MEMORY.md',
  user: '认识/USER.md',
  address: '设置 · 称呼',
  rules: '任务规则',
  mood: 'state/mood.json',
}

function nowIso() {
  return new Date().toISOString()
}

function editableSource(source) {
  return /^(review:(system|target)\.|outing:(scene|record)\.)/.test(String(source ?? ''))
}

function section(id, title, role, kind, text, source = 'runtime', empty = false) {
  return {
    id, title, role, kind, text: String(text ?? ''), source,
    empty: Boolean(empty),
    editable: editableSource(source),
  }
}

function totalChars(sections) {
  return sections.reduce((sum, item) => sum + String(item.text ?? '').length, 0)
}

function previewRuntime(config) {
  let tools = []
  try {
    tools = describeTaTools(config)
  } catch {
    tools = []
  }
  const agent = {
    id: 'task-preview',
    ctx: { tools: { getAll: () => tools } },
  }
  const ctx = {
    agentPresets: { presetForSession: () => 'ta' },
    agents: { get: id => (id === 'task-preview' ? agent : null) },
    get: () => undefined,
  }
  const session = { id: 'task-preview', header: { id: 'task-preview', cwd: config.taHome } }
  return { ctx, session, tools }
}

function toolLine(tool) {
  const schema = tool.parameters ? `\n  参数：${JSON.stringify(tool.parameters)}` : ''
  return `- ${tool.name}：${tool.description}${schema}`
}

function commonSystemSections(config, task, pathOverrides = null) {
  const { ctx, session, tools } = previewRuntime(config)
  const sections = composeSessionSections(ctx, session, config, {
    taskId: task.id === 'chat' ? 'chat' : task.id,
    pathOverrides,
    includeEmpty: true,
  }).map(block => section(
    `context.${block.id}`,
    block.title,
    'system',
    'context',
    block.text,
    CONTEXT_SOURCE[block.id] ?? 'runtime',
    block.empty,
  ))
  if (task.tools.length > 0) {
    const wanted = task.id === 'chat' ? tools : tools.filter(tool => task.tools.includes(tool.name))
    if (wanted.length > 0) {
      sections.push(section(
        'tools',
        '工具面',
        'tool',
        'tools',
        wanted.map(toolLine).join('\n'),
        '运行时工具注册表',
      ))
    }
  }
  return sections
}

function pathOptions(task) {
  if (task.id === 'chat') return CHAT_OPTIONS.map(option => ({ ...option }))
  if (task.id === 'outing') {
    return OUTING_ORDER
      .map(id => task.stages.find(stage => stage.id === id))
      .filter(Boolean)
      .map(stage => ({
        id: stage.id, title: stage.title, kind: stage.kind, optional: stage.optional,
      }))
  }
  return task.stages.map(stage => ({
    id: stage.id, title: stage.title, kind: stage.kind, optional: stage.optional,
  }))
}

function resolveStep(task, step) {
  const options = pathOptions(task)
  if (typeof step !== 'string' || step.length === 0) {
    const preferred = DEFAULT_STEP[task.id]
    return options.find(option => option.id === preferred) ?? options[0]
  }
  const selected = options.find(option => option.id === step)
  if (!selected) throw badRequest('TASK_PREVIEW_STEP_INVALID', '没有这条调用路径')
  return selected
}

/** 把客户端提交的 blocks 草稿合并到当前提示词组成；只接受已注册的块与字段。 */
function compositionOverrides(config, taskId, draftPaths) {
  if (!draftPaths || typeof draftPaths !== 'object') return null
  const composition = readTaskComposition(config, taskId)
  if (!composition) return null
  const overrides = {}
  for (const path of composition.paths) {
    const submitted = draftPaths[path.id]
    if (!Array.isArray(submitted)) continue
    const byId = new Map(submitted.map(item => [String(item?.id ?? ''), item]))
    overrides[path.id] = path.blocks
      .map((block, index) => {
        const draft = byId.get(block.id)
        if (!draft) return { ...block, order: index }
        return {
          ...block,
          enabled: block.locked ? true : draft.enabled !== false,
          order: block.locked
            ? index
            : (Number.isSafeInteger(draft.order) ? draft.order : index),
        }
      })
      .sort((left, right) => left.order - right.order)
  }
  return overrides
}

function draftProfile(config, key, draftProfiles) {
  const current = readTaskProfile(config, key)?.profile ?? {}
  const submitted = draftProfiles?.[key]
  if (!submitted || typeof submitted !== 'object') return current
  return normalizeTaskProfile(key, { ...current, ...submitted })
}

function reviewPackWithDrafts(config, drafts) {
  const pack = readReviewPromptPack(config)
  if (!drafts || typeof drafts !== 'object') return pack
  const systems = { ...pack.systems }
  const specs = Object.fromEntries(Object.entries(pack.specs).map(([key, spec]) => [key, { ...spec }]))
  for (const [id, text] of Object.entries(drafts)) {
    if (typeof text !== 'string' || text.trim().length === 0) continue
    if (id.startsWith('system.')) {
      const key = id.slice('system.'.length)
      const record = pack.records[id]
      if (record && Object.hasOwn(systems, key)) systems[key] = `${text}\n${record.contract}`
    } else if (id.startsWith('target.')) {
      const [, key, field] = id.split('.')
      if (specs[key] && (field === 'criteria' || field === 'context')) specs[key][field] = text
    }
  }
  return { ...pack, systems, specs }
}

function outingPackWithDrafts(config, drafts) {
  const pack = readOutingPromptPack(config)
  if (!drafts || typeof drafts !== 'object') return pack
  const texts = { ...pack.texts }
  for (const [id, text] of Object.entries(drafts)) {
    if (typeof text === 'string' && text.trim().length > 0 && Object.hasOwn(texts, id)) texts[id] = text
  }
  return { ...pack, texts }
}

async function collectPreviewMaterials(host, config, runDate, { wide = false } = {}) {
  return collectAllMaterials({
    config,
    query: host?.ctx?.get?.('sessionQuery'),
    cursors: readSessionCursors(config),
    consumption: readConsumption(config),
    runDate,
    imMode: imModeFor(config),
    windowDays: wide ? 7 : 1,
    useCursors: true,
    advanceCursors: false,
    weekly: false,
  })
}

function materialSummary(materials) {
  return materials.map(material => ({
    id: material.id,
    kind: material.kind,
    date: material.date ?? null,
    chars: material.chars,
    truncated: material.truncated === true,
    consumedFor: material.consumedFor ?? [],
  }))
}

function selectedMaterials(config, key, profile, pool, runDate) {
  return selectTaskMaterials(config, key, pool, { runDate, profile })
}

function skippedStage(id, title, kind, reason, extra = {}) {
  return {
    id,
    title,
    kind,
    status: 'skipped',
    reason,
    selectedMaterials: [],
    sections: [],
    usedMaterialIds: [],
    ...extra,
  }
}

function emotionPreview(config, pack, materials, { pathOverrides }) {
  const currentMood = readMood(config)
  const appraisals = materials.map(material => `- ${material.text}`).join('\n')
  const composed = composeEmotionInput(config, {
    currentMood,
    appraisals,
    materialIds: materials.map(material => material.id),
    pathOverrides,
  })
  const base = {
    id: 'emotion',
    title: '情绪整理',
    kind: 'single',
    optional: true,
    selectedMaterials: materialSummary(materials),
    usedMaterialIds: composed.usedMaterialIds,
  }
  if (composed.usedMaterialIds.length === 0) {
    return {
      ...base,
      status: 'skipped',
      reason: 'no-evidence',
      sections: [
        section('emotion.system', '情绪系统提示', 'system', 'system', pack.systems.emotion, 'review:system.emotion'),
        section('emotion.notice', '情绪输入', 'user', 'notice', '没有素材进入本次请求；运行时会跳过情绪阶段。', 'runtime'),
      ],
    }
  }
  return {
    ...base,
    status: 'ready',
    sections: [
      section('emotion.system', '情绪系统提示', 'system', 'system', pack.systems.emotion, 'review:system.emotion'),
      section('emotion.input', '情绪输入', 'user', 'input', composed.text, 'runtime'),
    ],
  }
}

function diaryPreview(config, pack, materials, runDate, { pathOverrides }) {
  const soulText = readCore(config, 'SOUL.md')
  const recentText = readCore(config, 'RECENT-MEMORY.md')
  const spec = pack.specs.diary
  const composed = composeDiaryInput(config, {
    soul: soulText,
    mood: readMood(config),
    materialsText: formatMaterialsForPrompt(materials),
    recent: recentText,
    date: runDate,
    criteria: spec.criteria,
    context: spec.context,
    materialIds: materials.map(material => material.id),
    pathOverrides,
  })
  const base = {
    id: 'diary',
    title: '写日记',
    kind: 'single',
    selectedMaterials: materialSummary(materials),
    usedMaterialIds: composed.usedMaterialIds,
  }
  if (composed.usedMaterialIds.length === 0) {
    return {
      ...base,
      status: 'skipped',
      reason: 'no-evidence',
      sections: [
        section('diary.system', '日记系统提示', 'system', 'system', pack.systems.diary, 'review:system.diary'),
        section('diary.notice', '日记输入', 'user', 'notice', '没有素材进入本次请求；运行时会跳过日记。', 'runtime'),
      ],
    }
  }
  return {
    ...base,
    status: 'ready',
    sections: [
      section('diary.system', '日记系统提示', 'system', 'system', pack.systems.diary, 'review:system.diary'),
      section('diary.input', '日记输入', 'user', 'input', composed.text, 'runtime'),
    ],
  }
}

function targetPreview(config, pack, target, materials, {
  recentText, soulValue, pathOverrides,
}) {
  const spec = pack.specs[target]
  const current = readCore(config, spec.path)
  const materialsText = formatMaterialsForPrompt(materials)
  const composed = composeJudgmentInput(config, `review.${target}.judgment`, {
    spec: { ...spec, soulValue },
    current,
    materialsText,
    soulValue,
    materialIds: materials.map(material => material.id),
    pathOverrides,
  })
  const title = target === 'recent'
    ? '最近记着的事'
    : (target === 'self' ? '对自己的理解' : '对对方的认识')
  const base = {
    id: target,
    title,
    kind: 'judgment-writing',
    optional: target === 'self' || target === 'user' ? 'weekly' : false,
    selectedMaterials: materialSummary(materials),
    usedMaterialIds: composed.usedMaterialIds,
  }
  if (composed.usedMaterialIds.length === 0) {
    return {
      ...base,
      status: 'skipped',
      reason: 'no-evidence',
      sections: [
        section(`${target}.judgment.system`, '判断系统提示', 'system', 'system', pack.systems.judgment, `review:system.judgment`),
        section(`${target}.judgment.notice`, '判断输入', 'user', 'notice', '没有素材进入本次判断请求；运行时会跳过这个目标。', 'runtime'),
      ],
    }
  }
  return {
    ...base,
    status: 'waiting',
    waiting: true,
    sections: [
      section(`${target}.judgment.system`, '判断系统提示', 'system', 'system', pack.systems.judgment, 'review:system.judgment'),
      section(`${target}.judgment.input`, '判断输入', 'user', 'input', composed.text, 'runtime'),
      section(`${target}.writing.system`, '写作系统提示', 'system', 'system', pack.systems.writing, 'review:system.writing'),
      section(
        `${target}.writing.waiting`,
        '写作输入',
        'user',
        'waiting',
        '等待判断完成；完整提示词不调用模型，因此不伪造判断结果和写作输入。',
        'runtime',
      ),
    ],
  }
}

function outingStage(config, task, option, {
  plan, pack, pathOverrides, draftTheme, profile,
}) {
  const history = recentOutings(config, Number(profile?.historyCount) || 3, { initialize: false })
  const critical = []
  let sections = []
  if (option.id === 'given') {
    const keyword = draftTheme !== null ? draftTheme.trim() : String(plan?.keyword ?? '').trim()
    sections = composeOutingSceneSections(config, 'given', {
      keyword: keyword || '（未设置下一次出门关键词）',
    }, { pathOverrides, pack }).map(item => section(
      `given.${item.id}`,
      item.kind === 'data' ? '模式数据头' : (item.kind === 'contract' ? '工具契约' : (item.kind === 'record' ? '记录写作提示' : '场景说明')),
      'user',
      item.kind,
      item.text,
      item.source,
    ))
    return {
      id: 'given',
      title: '给定关键词',
      kind: 'session',
      status: 'ready',
      theme: {
        value: keyword,
        draft: draftTheme !== null,
        source: draftTheme !== null ? 'draft' : 'plan',
      },
      sections,
      usedMaterialIds: [],
    }
  }
  if (option.id === 'random') {
    const hidden = Array.isArray(plan?.hiddenSeeds) ? plan.hiddenSeeds.length : 0
    const candidates = hidden > 0
      ? [`（已保留 ${hidden} 个隐藏候选，设置页不展开逐字候选）`]
      : ['（当前没有隐藏候选，运行时再生成）']
    critical.push(...(hidden > 0 ? ['隐藏候选只显示数量，不显示逐字文本。'] : []))
    sections = composeOutingSceneSections(config, 'random', { candidates }, { pathOverrides, pack }).map(item => section(
      `random.${item.id}`,
      item.kind === 'data' ? '模式数据头' : (item.kind === 'contract' ? '工具契约' : (item.kind === 'record' ? '记录写作提示' : '场景说明')),
      'user',
      item.kind,
      item.text,
      item.source,
    ))
    return {
      id: 'random',
      title: '随机候选',
      kind: 'session',
      status: 'ready',
      hiddenCandidates: { count: hidden, source: plan?.seedSource ?? null },
      redacted: hidden > 0,
      sections,
      usedMaterialIds: [],
    }
  }
  sections = composeOutingSceneSections(config, 'deepen', { history }, { pathOverrides, pack }).map(item => section(
    `deepen.${item.id}`,
    item.kind === 'data' ? '模式数据头' : (item.kind === 'contract' ? '工具契约' : (item.kind === 'record' ? '记录写作提示' : '场景说明')),
    'user',
    item.kind,
    item.text,
    item.source,
  ))
  return {
    id: 'deepen',
    title: '深入',
    kind: 'session',
    status: 'ready',
    sections,
    usedMaterialIds: [],
  }
}

function workspaceStage(config, { pathOverrides, pack }) {
  const sections = composeOutingSceneSections(config, 'jurisdiction', {}, { pathOverrides, pack })
    .map(item => section(
      `jurisdiction.${item.id}`,
      item.kind === 'data' ? '模式数据头' : (item.kind === 'contract' ? '工具契约' : (item.kind === 'record' ? '记录写作提示' : '场景说明')),
      'user',
      item.kind,
      item.text,
      item.source,
    ))
  return {
    id: 'jurisdiction',
    title: '辖区查看',
    kind: 'session',
    status: 'ready',
    sections,
    usedMaterialIds: [],
  }
}

function chatStage(config, option, { pathOverrides }) {
  if (option.id === 'user') {
    return {
      id: 'user',
      title: '用户对话',
      kind: 'session',
      status: 'waiting',
      sections: [
        section('chat.user', '本轮用户消息', 'user', 'waiting', '完整提示词未绑定具体会话；真实用户消息与会话历史在运行时由 DSH 注入。', 'runtime'),
      ],
      usedMaterialIds: [],
    }
  }
  const mode = option.id === 'heartbeat' ? 'heartbeat' : 'say'
  const text = mode === 'say' ? '<Ta 生成的一句主动消息>' : ''
  const scene = composeChatScene(config, mode, text, { pathOverrides })
  return {
    id: option.id,
    title: option.title,
    kind: 'session',
    status: 'ready',
    sections: [section(
      `${option.id}.scene`,
      option.title,
      'user',
      'scene',
      scene,
      mode === 'heartbeat' ? 'code' : 'code',
    )],
    usedMaterialIds: [],
  }
}

export async function readTaskPreview(host, id, { step = null, draft = null } = {}) {
  const config = host.config
  const task = getTaskDefinition(id)
  if (!task) return null
  const option = resolveStep(task, step)
  const draftPaths = draft?.paths
  const draftProfiles = draft?.profiles
  const draftPrompts = draft?.prompts
  const draftTheme = typeof draft?.theme === 'string' ? draft.theme : null
  const pathOverrides = compositionOverrides(config, task.id, draftPaths)
  const runDate = todayText(config)
  const warnings = []
  const omissions = []
  if (draftPaths || draftProfiles || draftPrompts || draftTheme !== null) {
    warnings.push('当前完整提示词使用未保存草稿；只有保存后才会影响下一次运行。')
  }

  let materials = []
  let wideMaterials = []
  let pack = null
  let stage = null

  if (task.id === 'review' || task.id === 'diary') {
    pack = reviewPackWithDrafts(config, draftPrompts?.review)
    const base = await collectPreviewMaterials(host, config, runDate)
    materials = base.materials
    wideMaterials = materials
    warnings.push(...(base.warnings ?? []))
    const profileFor = key => draftProfile(config, key, draftProfiles)
    const poolFor = profile => (profile.timeRange === 'day' ? materials : wideMaterials)
    const needsWide = task.id === 'review'
      || (task.id === 'diary' && profileFor('diary').timeRange !== 'day')
    if (needsWide) {
      const wide = await collectPreviewMaterials(host, config, runDate, { wide: true })
      wideMaterials = wide.materials
      warnings.push(...(wide.warnings ?? []))
    }
    if (task.id === 'diary') {
      const profile = profileFor('diary')
      const selected = selectedMaterials(config, 'diary', profile, poolFor(profile), runDate)
      stage = diaryPreview(config, pack, selected, runDate, { pathOverrides })
    } else if (option.id === 'emotion') {
      const profile = profileFor('review.emotion')
      const selected = selectedMaterials(config, 'review.emotion', profile, poolFor(profile), runDate)
      stage = emotionPreview(config, pack, selected, { pathOverrides })
    } else {
      const profile = profileFor(`review.${option.id}`)
      const selected = selectedMaterials(config, `review.${option.id}`, profile, poolFor(profile), runDate)
      const soulText = readCore(config, 'SOUL.md')
      stage = targetPreview(config, pack, option.id, selected, {
        recentText: readCore(config, 'RECENT-MEMORY.md'),
        soulValue: soulValueSection(soulText),
        pathOverrides,
      })
      omissions.push('写作输入依赖判断结果；完整提示词不调用模型，只显示等待状态。')
    }
  } else if (task.id === 'outing') {
    pack = outingPackWithDrafts(config, draftPrompts?.outing)
    const profile = draftProfile(config, 'outing', draftProfiles)
    stage = outingStage(config, task, option, {
      plan: readPlan(config),
      pack,
      pathOverrides,
      draftTheme,
      profile,
    })
  } else if (task.id === 'workspace') {
    pack = outingPackWithDrafts(config, draftPrompts?.outing)
    stage = workspaceStage(config, { pathOverrides, pack })
  } else if (task.id === 'chat') {
    stage = chatStage(config, option, { pathOverrides })
    if (option.id === 'user') {
      omissions.push('未绑定具体会话；用户消息、会话历史与最终宿主请求不在完整提示词中。')
    } else if (option.id === 'say') {
      omissions.push('主动消息正文由 ta_say 在运行时提供；完整提示词只显示固定场景。')
    }
  }

  const sections = task.id === 'chat' || task.id === 'outing' || task.id === 'workspace'
    ? commonSystemSections(config, task, pathOverrides)
    : []
  if (task.id === 'chat' || task.id === 'outing' || task.id === 'workspace') {
    omissions.push('宿主继承的只读工具、最终 system 前缀与历史裁剪不在插件可见范围；实际注册以会话为准。')
  }
  const stages = stage ? [stage] : []
  const usedMaterialIds = [...new Set(stages.flatMap(item => item.usedMaterialIds ?? []))]
  const completeness = stages.some(item => item.status === 'waiting') ? 'waiting' : 'plugin'
  const rules = getTaskRules(config, task.id, option.id, {
    kind: task.id === 'review' || task.id === 'diary' ? 'direct' : 'session',
    ...(task.id === 'review' || task.id === 'diary' ? { reviewPack: pack } : {}),
    ...(task.id === 'outing' || task.id === 'workspace' ? { outingPack: pack } : {}),
  })

  return {
    taskId: task.id,
    title: task.title,
    mode: 'current',
    generatedAt: nowIso(),
    requestedStep: step,
    step: option.id,
    options: pathOptions(task),
    selected: option,
    draftApplied: {
      layout: Boolean(pathOverrides),
      materials: Boolean(draftProfiles),
      prompts: Boolean(draftPrompts),
      theme: draftTheme !== null,
    },
    warnings,
    omissions,
    completeness,
    sections,
    stages,
    rules,
    usedMaterialIds,
    revision: pack?.revision ?? null,
    profileRevision: readTaskProfiles(config).revision,
    stats: {
      chars: totalChars([...sections, ...stages.flatMap(item => item.sections)]),
      sections: sections.length,
      stages: stages.length,
    },
  }
}
