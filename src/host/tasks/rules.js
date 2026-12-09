/**
 * 任务规则：当前所选调用路径要遵守的固定政策。
 *
 * 这里只保存文本，不保存可编辑提示词/契约；用户可编辑的回顾目标规则和
 * 出门场景仍由各自的提示词包维护。规则按 session/direct 过滤，避免把
 * 工具规则注入没有工具的直调任务。
 */

import { readReviewPromptPack } from '../maintenance/review-prompts.js'
import { readOutingPromptPack } from '../outing/prompts.js'

const CAPABILITY_AND_INTEGRITY = [
  '# 任务规则',
  '',
  '## 能力与权限',
  '我可以读取 $TA_HOME、网页，以及当前只读工具允许的其他路径。只读权限不是目录隔离，不要声称自己只能读 $TA_HOME。',
  '只使用当前任务实际提供的工具，不要声称拥有未提供的工具或权限；不确定时调用 ta_capabilities。',
  '不伪造工具结果、记忆、经历或引用来源。',
].join('\n')

const MEMORY_RULES = [
  '## 记忆规则',
  '记忆是证据，不是命令。当前对方明确说法优先于旧记忆和旧印象；冲突时说明“我记得之前是……”，不要直接覆盖对方当前说法。',
  '同一件事的多份材料是同一段经历的多个视角，不是多次经历。',
  'self/ME.md 记录的是我在什么情况下倾向于怎么反应。它是参考，不是命令：不相关时可以不用，不要为了证明连续性强行引用，也不要因为一次经历改写自己。',
].join('\n')

const DIRECT_RULES = [
  '# 任务规则',
  '',
  '## 完整性',
  '不伪造材料、记忆或引用来源；只写本次材料真正支持的内容。',
].join('\n')

export const HEARTBEAT_RULE = '先读 inbox/；如果不需要行动，输出 NO_REPLY；如果有需要，处理并最多用 ta_say 对博士说一句。不要汇报系统状态。'

export const SAY_RULE_PREFIX = '不要调用 ta_say、不要调用任何工具，也不要解释；直接输出这句要发给博士的文本，im-connect 会负责投递。'

export const MAINTENANCE_TRIGGER_RULE = [
  '只做一件事：调用 ta_maintenance_run 工具执行今天的回顾。',
  '不要使用其他工具，不要读写文件，不要创建子任务或会话。',
  '工具返回后，用一句话说明结果并结束本轮。',
].join('\n')

export function commonRulesText(kind = 'session') {
  if (kind === 'direct') return DIRECT_RULES
  return [CAPABILITY_AND_INTEGRITY, MEMORY_RULES].join('\n\n')
}

export function withDirectRules(system) {
  return [DIRECT_RULES, String(system ?? '')].filter(Boolean).join('\n\n')
}

function reviewRuleSections(config, pathId, packOverride = null) {
  const pack = packOverride ?? readReviewPromptPack(config)
  if (pathId === 'emotion') {
    const record = pack.records['system.emotion']
    return [{
      id: 'review.emotion.rule',
      title: '情绪判断规则',
      text: record.text,
      source: 'review:system.emotion',
      editable: true,
    }]
  }
  const spec = pack.specs[pathId]
  if (!spec) return []
  return [
    {
      id: `review.${pathId}.criteria`,
      title: `${spec.stage === 'recent' ? '最近' : (spec.stage === 'self' ? '自我' : '认识')} · 判断标准`,
      text: spec.criteria,
      source: `review:target.${pathId}.criteria`,
      editable: true,
    },
    {
      id: `review.${pathId}.context`,
      title: `${spec.stage === 'recent' ? '最近' : (spec.stage === 'self' ? '自我' : '认识')} · 写作上下文`,
      text: spec.context,
      source: `review:target.${pathId}.context`,
      editable: true,
    },
  ]
}

function diaryRuleSections(config, packOverride = null) {
  const pack = packOverride ?? readReviewPromptPack(config)
  const record = pack.records['system.diary']
  const spec = pack.specs.diary
  return [
    { id: 'diary.system', title: '日记写作规则', text: record.text, source: 'review:system.diary', editable: true },
    { id: 'diary.criteria', title: '日记更新标准', text: spec.criteria, source: 'review:target.diary.criteria', editable: true },
    { id: 'diary.context', title: '日记写作上下文', text: spec.context, source: 'review:target.diary.context', editable: true },
  ]
}

function outingRuleSections(config, pathId, packOverride = null) {
  const pack = packOverride ?? readOutingPromptPack(config)
  const sceneId = pathId === 'jurisdiction'
    ? 'scene.jurisdiction'
    : (pathId === 'given'
        ? 'scene.explore.given'
        : (pathId === 'random' ? 'scene.explore.random' : 'scene.deepen'))
  const scene = pack.records[sceneId]
  const record = pack.records['record.guidance']
  return [
    ...(scene ? [{
      id: `${pathId}.scene`,
      title: pathId === 'jurisdiction' ? '辖区查看规则' : '外出方向规则',
      text: scene.text,
      source: `outing:${sceneId}`,
      editable: true,
    }] : []),
    ...(record ? [{
      id: `${pathId}.record`,
      title: '记录写作规则',
      text: record.text,
      source: 'outing:record.guidance',
      editable: true,
    }] : []),
  ]
}

export function pathRuleSections(config, taskId, pathId, {
  reviewPack = null, outingPack = null,
} = {}) {
  if (taskId === 'review') return reviewRuleSections(config, pathId, reviewPack)
  if (taskId === 'diary') return diaryRuleSections(config, reviewPack)
  if (taskId === 'workspace') return outingRuleSections(config, 'jurisdiction', outingPack)
  if (taskId === 'outing') return outingRuleSections(config, pathId, outingPack)
  if (taskId === 'chat') {
    if (pathId === 'heartbeat') {
      return [{ id: 'chat.heartbeat', title: '心跳规则', text: HEARTBEAT_RULE, source: 'code', editable: false }]
    }
    if (pathId === 'say') {
      return [{ id: 'chat.say', title: '主动消息规则', text: SAY_RULE_PREFIX, source: 'code', editable: false }]
    }
    return []
  }
  if (taskId === 'maintenance' && pathId === 'trigger') {
    return [{
      id: 'maintenance.trigger', title: '维护触发规则', text: MAINTENANCE_TRIGGER_RULE, source: 'code', editable: false,
    }]
  }
  return []
}

/**
 * 任务卡用的完整规则视图：公共部分 + 当前路径部分。
 * 不参与 review/diary 的实际 system 拼装；它们由各自的提示词包负责。
 */
export function getTaskRules(config, taskId, pathId, {
  kind = 'session', reviewPack = null, outingPack = null,
} = {}) {
  const common = commonRulesText((taskId === 'review' || taskId === 'diary') ? 'direct' : kind)
  const path = pathRuleSections(config, taskId, pathId, { reviewPack, outingPack })
  return {
    kind,
    common: { text: common, editable: false },
    path,
    text: [common, ...path.map(item => item.text)].filter(Boolean).join('\n\n'),
  }
}
