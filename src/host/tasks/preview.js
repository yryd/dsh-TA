/**
 * 任务实际拼装预览。
 *
 * 预览必须复用运行时同一套文本生成函数；这里只负责取数据、按阶段拼装、
 * 标注来源/角色，不另写一套“看起来差不多”的提示词。
 */

import { addLocalDays, todayText } from '../storage/index.js'
import { collectAllMaterials, formatMaterialsForPrompt } from '../maintenance/collect.js'
import { readConsumption } from '../maintenance/consumption.js'
import { readSessionCursors } from '../maintenance/cursors.js'
import {
  diaryPrompt, emotionPrompt, judgmentPrompt, soulValueSection, writingPrompt,
} from '../maintenance/prompts.js'
import { readReviewPromptPack } from '../maintenance/review-prompts.js'
import { readCore } from '../maintenance/stages.js'
import { capabilityText, personaText } from '../identity.js'
import { composeOutingScene } from '../outing/prompts.js'
import { recentOutings } from '../outing/history.js'
import { readPlan } from '../outing/plan.js'
import { imModeFor } from '../settings/im.js'
import { memoryGuidanceText } from '../prompts.js'
import { moodLine, readMood } from '../state/index.js'
import { heartbeatScene, sayScene } from '../scenes.js'
import { getTaskDefinition } from './registry.js'
import { readTaskProfile, selectTaskMaterials, readTaskProfiles } from './profiles.js'

function nowIso() {
  return new Date().toISOString()
}

function section(id, title, role, text, source = 'runtime') {
  return { id, title, role, text: String(text ?? ''), source }
}

function totalChars(sections) {
  return sections.reduce((sum, item) => sum + String(item.text ?? '').length, 0)
}

function commonSystemSections(config, task) {
  const previewCtx = {
    agentPresets: { presetForSession: () => 'ta' },
    agents: { get: () => null },
  }
  const previewSession = {
    id: 'task-preview',
    header: { id: 'task-preview', cwd: config.taHome },
  }
  const sections = [
    section('persona', '人格', 'system', personaText(previewCtx, previewSession, config), 'files'),
    section('capability', '能力边界', 'system', capabilityText(previewCtx, previewSession, config), 'policy'),
    section('memory', '记忆规则', 'system', memoryGuidanceText(config), 'policy'),
    section('mood', '心情', 'system', moodLine(config), 'data'),
  ]
  if (task.tools.length > 0) {
    const text = task.id === 'chat'
      ? '当前会话实际注册的 ta_* 工具；预览不绑定具体会话，完整工具面以实际会话为准。'
      : task.tools.map(name => `- ${name}`).join('\n')
    sections.push(section('tools', '工具面', 'tools', text, 'runtime'))
  }
  return sections
}

function sampleMaterials(runDate) {
  const yesterday = addLocalDays(runDate, -1)
  const earlier = addLocalDays(runDate, -3)
  return [
    {
      id: `chat:sample:${runDate}`, kind: 'chat', date: runDate, chars: 80, consumedFor: [],
      text: '[09:12] 对方：今天想把书架最上面一层整理一下。\n[09:15] 我：可以先从旧笔记本开始，别急着全搬下来。',
    },
    {
      id: `outing:sample:${runDate}`, kind: 'outing', date: runDate, chars: 90, consumedFor: [],
      text: '关键词：旧书修复。看到有人用无酸胶带补书脊，也有人说先别动，保留原样。',
    },
    {
      id: `note:sample:${runDate}`, kind: 'note', date: runDate, chars: 45, consumedFor: [],
      text: '书架的木头有点变形，等天气干燥一点再处理。',
    },
    {
      id: `appraisal:sample:${runDate}`, kind: 'appraisal', date: runDate, chars: 55, consumedFor: [],
      text: '整理旧物时有点舍不得，也有一种把事情慢慢做好的踏实感。',
    },
    {
      id: `correction:sample:${runDate}`, kind: 'correction', date: runDate, chars: 35, consumedFor: [],
      text: '[preference] 对方不喜欢被催着做决定。',
    },
    {
      id: `diary:sample:${yesterday}`, kind: 'diary', date: yesterday, chars: 70, consumedFor: [],
      text: '昨天把纸箱分成了三类，发现自己还是会把“以后可能有用”的东西留下来。',
    },
    {
      id: `chat:sample:${earlier}`, kind: 'chat', date: earlier, chars: 60, consumedFor: [],
      text: '对方提到，整理不是把东西变少，而是知道每样东西为什么留下。',
    },
  ]
}

async function collectActualMaterials(host, config, runDate, { windowDays = 1 } = {}) {
  const result = await collectAllMaterials({
    config,
    query: host?.ctx?.get?.('sessionQuery'),
    cursors: readSessionCursors(config),
    consumption: readConsumption(config),
    runDate,
    imMode: imModeFor(config),
    windowDays,
    useCursors: false,
    advanceCursors: false,
    weekly: false,
  })
  return result
}

function sampleDecision() {
  return {
    decision: 'UPDATE',
    reason: '样例：出现了一个值得记下的变化',
    changes: ['样例变化'],
    decay: [],
  }
}

function dynamicContext(spec, { recentText, materialsText, soulValue }) {
  if (spec.stage === 'self') return `当前 RECENT：\n${recentText || '（空）'}\n\n最近素材：\n${materialsText}`
  if (spec.stage === 'user') return `对方明确表达与待纠正内容：\n${materialsText}`
  return `SOUL 价值段：\n${soulValue}\n\n最近素材：\n${materialsText}`
}

function targetPreview(config, pack, target, materials, {
  runDate, mode, recentText, soulText, soulValue,
}) {
  const spec = pack.specs[target]
  const current = readCore(config, spec.path)
  const materialsText = formatMaterialsForPrompt(materials)
  const stageSpec = { ...spec, soulValue }
  const judgmentInput = judgmentPrompt({ spec: stageSpec, current, materialsText })
  const decision = sampleDecision()
  const writingInput = writingPrompt({
    spec,
    current,
    decision,
    context: spec.context,
    materialsContext: dynamicContext(spec, {
      recentText,
      materialsText,
      soulValue,
    }),
  })
  return {
    id: target,
    title: target === 'recent' ? '最近记着的事' : (target === 'self' ? '对自己的理解' : '对对方的认识'),
    kind: 'judgment-writing',
    optional: target === 'self' || target === 'user' ? 'weekly' : false,
    selectedMaterials: materials.map(material => ({
      id: material.id, kind: material.kind, date: material.date ?? null, chars: material.chars,
    })),
    sections: [
      section(`${target}.judgment.system`, '判断系统提示', 'system', pack.systems.judgment, `review:${target}.judgment`),
      section(`${target}.judgment.input`, '判断输入', 'input', judgmentInput, 'runtime'),
      section(`${target}.writing.system`, '写作系统提示', 'system', pack.systems.writing, `review:${target}.writing`),
      section(`${target}.writing.input`, '写作输入', 'input', writingInput, 'runtime'),
    ],
    mode,
    revision: pack.revision,
  }
}

function emotionPreview(config, pack, materials) {
  const currentMood = readMood(config)
  const appraisals = materials.map(material => `- ${material.text}`).join('\n')
  return {
    id: 'emotion',
    title: '情绪整理',
    kind: 'single',
    optional: true,
    selectedMaterials: materials.map(material => ({
      id: material.id, kind: material.kind, date: material.date ?? null, chars: material.chars,
    })),
    sections: [
      section('emotion.system', '情绪系统提示', 'system', pack.systems.emotion, 'review:emotion'),
      section('emotion.input', '情绪输入', 'input', emotionPrompt({ currentMood, appraisals }), 'runtime'),
    ],
    revision: pack.revision,
  }
}

function diaryPreview(config, pack, materials, runDate) {
  const soulText = readCore(config, 'SOUL.md')
  const recentText = readCore(config, 'RECENT-MEMORY.md')
  const spec = pack.specs.diary
  const input = diaryPrompt({
    soul: soulText,
    mood: readMood(config),
    materialsText: formatMaterialsForPrompt(materials),
    recent: recentText,
    date: runDate,
    criteria: spec.criteria,
    context: spec.context,
  })
  return {
    id: 'diary',
    title: '写日记',
    kind: 'single',
    selectedMaterials: materials.map(material => ({
      id: material.id, kind: material.kind, date: material.date ?? null, chars: material.chars,
    })),
    sections: [
      section('diary.system', '日记系统提示', 'system', pack.systems.diary, 'review:diary'),
      section('diary.input', '日记输入', 'input', input, 'runtime'),
    ],
    revision: pack.revision,
  }
}

function outingData(scene) {
  if (scene === 'deepen') {
    return {
      history: [
        { date: '2026-12-04', keyword: '旧书修复', followup: '想找无酸胶带的替代方案' },
        { date: '2026-12-02', keyword: '纸箱收纳', followup: '' },
        { date: '2026-11-28', keyword: '书架木材', followup: '' },
      ],
    }
  }
  if (scene === 'given') return { keyword: '旧书修复' }
  return { candidates: ['旧书修复', '纸箱收纳', '书架木材'] }
}

function outingPreview(config, task, { actual = false } = {}) {
  const profile = readTaskProfile(config, 'outing')?.profile ?? {}
  const history = actual
    ? recentOutings(config, Number(profile.historyCount) || 3)
    : outingData('deepen').history
  const plan = actual ? readPlan(config) : null
  const givenKeyword = actual
    ? (plan?.keyword || '（当前没有设置下一次出门关键词）')
    : '旧书修复'
  const randomCandidates = actual
    ? (Array.isArray(plan?.hiddenSeeds) && plan.hiddenSeeds.length > 0
        ? [`（已保留 ${plan.hiddenSeeds.length} 个隐藏候选，设置页不展开）`]
        : ['（当前没有隐藏候选，运行时再生成）'])
    : ['旧书修复', '纸箱收纳', '书架木材']
  const variants = [
    { id: 'deepen', title: '深入', scene: 'deepen', data: { history } },
    { id: 'given', title: '给定关键词', scene: 'given', data: { keyword: givenKeyword } },
    { id: 'random', title: '随机候选', scene: 'random', data: { candidates: randomCandidates } },
  ]
  return variants.map(variant => ({
    id: variant.id,
    title: variant.title,
    kind: 'session',
    sections: [
      section(`${variant.id}.scene`, '场景消息', 'user', composeOutingScene(config, variant.scene, variant.data), 'outing-pack'),
    ],
    mode: actual ? 'actual' : 'sample',
  }))
}

function workspacePreview(config) {
  return [{
    id: 'jurisdiction',
    title: '辖区查看',
    kind: 'session',
    sections: [
      section('jurisdiction.scene', '场景消息', 'user', composeOutingScene(config, 'jurisdiction', {}), 'outing-pack'),
    ],
    mode: 'sample',
  }]
}

export async function readTaskPreview(host, id, { mode = 'sample' } = {}) {
  const config = host.config
  const task = getTaskDefinition(id)
  if (!task) return null
  const runDate = todayText(config)
  const wantActual = mode === 'actual'
  const warnings = []
  let actualMode = wantActual
  let materials = sampleMaterials(runDate)
  let wideMaterials = materials

  if (wantActual && (task.id === 'review' || task.id === 'diary')) {
    try {
      const base = await collectActualMaterials(host, config, runDate, { windowDays: 1 })
      materials = base.materials
      wideMaterials = materials
      if (task.id === 'review'
        || (task.id === 'diary' && readTaskProfile(config, 'diary')?.profile?.timeRange !== 'day')) {
        const wide = await collectActualMaterials(host, config, runDate, { windowDays: 7 })
        wideMaterials = wide.materials
      }
      warnings.push(...(base.warnings ?? []))
      if (task.id === 'review') {
        warnings.push('写作阶段使用样例决策；判断结果由运行时模型产生，预览不调用模型。')
      }
    } catch (error) {
      actualMode = false
      warnings.push(`无法读取实际素材，改用样例：${error?.message ?? error}`)
    }
  }

  if (task.id === 'chat') {
    const sections = commonSystemSections(config, task)
    const stages = [
      {
        id: 'heartbeat',
        title: '心跳',
        kind: 'session',
        sections: [section('heartbeat.scene', '心跳情境', 'user', heartbeatScene(), 'code')],
        mode: 'sample',
      },
      {
        id: 'say',
        title: '主动消息',
        kind: 'session',
        sections: [section('say.scene', '主动消息情境', 'user', sayScene('（样例：想对对方说的一句话）'), 'code')],
        mode: 'sample',
      },
    ]
    return {
      taskId: task.id,
      title: task.title,
      requestedMode: mode,
      mode: 'sample',
      actualMode,
      generatedAt: nowIso(),
      warnings: actualMode ? ['日常会话预览按当前配置拼装；不绑定具体运行中会话。'] : warnings,
      sections,
      stages,
      stats: {
        chars: totalChars([...sections, ...stages.flatMap(stage => stage.sections)]),
        sections: sections.length,
        stages: stages.length,
      },
    }
  }

  if (task.id === 'review' || task.id === 'diary') {
    const pack = readReviewPromptPack(config)
    const soulText = readCore(config, 'SOUL.md')
    const recentText = readCore(config, 'RECENT-MEMORY.md')
    const soulValue = soulValueSection(soulText)
    const base = materials
    const wide = wideMaterials
    const byKey = key => {
      const profile = readTaskProfile(config, key)?.profile
      return selectTaskMaterials(config, key, profile?.timeRange === 'day' ? base : wide, { runDate })
    }
    const stages = []
    if (task.id === 'review') {
      stages.push(emotionPreview(config, pack, byKey('review.emotion')))
      for (const target of ['recent', 'self', 'user']) {
        stages.push(targetPreview(config, pack, target, byKey(`review.${target}`), {
          runDate, mode: actualMode ? 'actual' : 'sample', recentText, soulText, soulValue,
        }))
      }
      warnings.push('自我/认识仅在周更或手动目标时运行；预览展示的是可执行拼装。')
    } else {
      stages.push(diaryPreview(config, pack, byKey('diary'), runDate))
    }
    // 回顾/日记是直调模型，不经过 Ta 会话的人格/能力/记忆/心情层。
    const sections = []
    return {
      taskId: task.id,
      title: task.title,
      requestedMode: mode,
      mode: actualMode ? 'actual' : 'sample',
      generatedAt: nowIso(),
      warnings,
      sections,
      stages,
      stats: {
        chars: totalChars([...sections, ...stages.flatMap(stage => stage.sections)]),
        sections: sections.length,
        stages: stages.length,
      },
      revision: pack.revision,
      profileRevision: readTaskProfiles(config).revision,
    }
  }

  if (task.id === 'outing') {
    const sections = commonSystemSections(config, task)
    const stages = outingPreview(config, task, { actual: actualMode })
    return {
      taskId: task.id,
      title: task.title,
      requestedMode: mode,
      mode: actualMode ? 'actual' : 'sample',
      generatedAt: nowIso(),
      warnings: actualMode
        ? ['外出预览使用当前计划/历史；隐藏候选与网页结果不在设置页展开。']
        : warnings,
      sections,
      stages,
      stats: {
        chars: totalChars([...sections, ...stages.flatMap(stage => stage.sections)]),
        sections: sections.length,
        stages: stages.length,
      },
    }
  }

  const sections = commonSystemSections(config, task)
  const stages = workspacePreview(config)
  return {
    taskId: task.id,
    title: task.title,
    requestedMode: mode,
    mode: 'sample',
    generatedAt: nowIso(),
    warnings: actualMode ? ['工作区调研预览使用样例数据；实际目录与对话由工具读取。'] : warnings,
    sections,
    stages,
    stats: {
      chars: totalChars([...sections, ...stages.flatMap(stage => stage.sections)]),
      sections: sections.length,
      stages: stages.length,
    },
  }
}
