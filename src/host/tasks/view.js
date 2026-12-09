/**
 * 任务详情：把任务定义、提示词来源、素材方案拼成只读视图数据。
 *
 * 这里不发送完整提示词正文；正文由完整提示词接口按需生成，避免设置页一次读太多。
 */

import { coreFileSummary } from '../identity.js'
import { listOutingPrompts } from '../outing/prompts.js'
import { readPlan } from '../outing/plan.js'
import { listReviewPrompts } from '../maintenance/review-prompts.js'
import { getTaskDefinition, listTaskSummaries, taskSummary } from './registry.js'
import {
  readTaskProfile, readTaskProfiles, taskProfilesHomeReady,
} from './profiles.js'

function reviewPromptItems(config, group) {
  const list = listReviewPrompts(config)
  return list.items
    .filter(item => item.group === group)
    .map(item => ({
      id: item.id,
      title: item.title,
      isCustom: item.isCustom,
      revision: item.revision,
      chars: item.chars,
      maxChars: item.maxChars,
    }))
}

function outingPromptItems(config, ids) {
  const list = listOutingPrompts(config)
  return list.items
    .filter(item => ids.includes(item.id))
    .map(item => ({
      id: item.id,
      title: item.title,
      isCustom: item.isCustom,
      revision: item.revision,
      chars: item.chars,
      maxChars: item.maxChars,
    }))
}

function promptView(config, prompt, taskId) {
  if (prompt.type === 'pack' && prompt.pack === 'review') {
    const group = prompt.id === 'review.system' ? 'system' : 'target'
    let items = reviewPromptItems(config, group)
    if (taskId === 'diary') {
      items = items.filter(item => item.id === 'system.diary' || item.id.startsWith('target.diary.'))
    }
    return { ...prompt, items }
  }
  if (prompt.type === 'pack' && prompt.pack === 'outing') {
    let ids = prompt.id === 'outing.record'
      ? ['record.guidance']
      : ['scene.deepen', 'scene.explore.given', 'scene.explore.random', 'scene.jurisdiction']
    if (taskId === 'workspace' && prompt.id !== 'outing.record') ids = ['scene.jurisdiction']
    if (taskId === 'outing' && prompt.id !== 'outing.record') {
      ids = ['scene.deepen', 'scene.explore.given', 'scene.explore.random']
    }
    return { ...prompt, items: outingPromptItems(config, ids) }
  }
  if (prompt.type === 'core') {
    const cores = coreFileSummary(config)
    const address = typeof config.addressAs === 'string' ? config.addressAs.trim() : ''
    return {
      ...prompt,
      items: [
        ...Object.entries(cores).map(([key, value]) => ({
          id: `core.${key}`,
          title: value.path,
          isCustom: value.exists,
          chars: value.chars,
          maxChars: value.cap,
          exists: value.exists,
          truncated: value.truncated,
        })),
        {
          id: 'core.address',
          title: '称呼',
          isCustom: Boolean(address),
          chars: address.length,
          maxChars: 40,
          exists: Boolean(address),
        },
      ],
    }
  }
  return { ...prompt, items: [] }
}

function materialsView(config, stage, task) {
  const key = stage.profileKey
  if (!key) return null
  const record = readTaskProfile(config, key)
  return {
    key,
    stageId: stage.id,
    homeReady: record.homeReady,
    revision: record.revision,
    isCustom: record.isCustom,
    default: record.default,
    profile: record.profile,
    mode: task.materials.mode,
    hint: task.materials.hint ?? '',
  }
}

export function readTaskList(config) {
  const profiles = readTaskProfiles(config)
  return {
    homeReady: taskProfilesHomeReady(config),
    profileRevision: profiles.revision,
    tasks: listTaskSummaries(),
  }
}

export function readTaskDetail(config, id) {
  const task = getTaskDefinition(id)
  if (!task) return null
  const profiles = readTaskProfiles(config)
  const plan = task.id === 'outing' ? readPlan(config) : null
  const stages = task.stages.map(stage => ({
    ...stage,
    materials: materialsView(config, stage, task),
  }))
  const materialKeys = [...new Set(stages.map(stage => stage.materials?.key).filter(Boolean))]
  return {
    homeReady: taskProfilesHomeReady(config),
    profileRevision: profiles.revision,
    task: taskSummary(task),
    stages,
    prompts: task.prompts.map(prompt => promptView(config, prompt, task.id)),
    tools: task.tools.slice(),
    outputs: task.outputs.slice(),
    materials: {
      mode: task.materials.mode,
      keys: materialKeys,
      hint: task.materials.hint ?? '',
    },
    ...(task.id === 'outing'
      ? {
          theme: {
            value: typeof plan?.keyword === 'string' ? plan.keyword : '',
            hiddenSeedCount: Array.isArray(plan?.hiddenSeeds) ? plan.hiddenSeeds.length : 0,
          },
        }
      : {}),
  }
}
