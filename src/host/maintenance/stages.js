/**
 * 维护阶段实现：情绪整合、日记、两段式目标更新；由 engine 负责编排。
 */
import { readdirSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import { localDateText, readTextIfExists, withinHome, writeAtomic } from '../storage/index.js'
import {
  applyEmotionUpdate, appraisalCountForDay, readAppraisals, readMood,
} from '../state/index.js'
import {
  composeDiaryInput, composeEmotionInput, composeJudgmentInput, composeWritingInput,
} from '../tasks/review-compose.js'
import { parseJsonOutput, validateDecision, validateEmotion, validateWriting } from './llm.js'
import { readOutingActive } from '../state/index.js'
import { sleep } from './sleep.js'

export function readCore(config, relative) {
  try {
    return readTextIfExists(withinHome(relative, config)) ?? ''
  } catch {
    return ''
  }
}

export async function waitForOuting({ config, now, maxWaitMs, pollMs, signal }) {
  const maxWait = Math.max(0, maxWaitMs)
  if (!readOutingActive(config)) return null
  const deadline = now() + maxWait
  while (now() < deadline) {
    if (signal?.aborted) return 'outing-active'
    await sleep(Math.min(pollMs, Math.max(0, deadline - now())))
    if (!readOutingActive(config)) return null
  }
  return 'outing-active'
}

export async function runEmotion({
  config, llm, runId, runDate, controller, nowMs, prompts, appraisalMaterials = null,
}) {
  const currentMood = readMood(config, nowMs)
  const rawAppraisals = readAppraisals(config)
    .filter(item => localDateText(config, Date.parse(item.at ?? '')) === runDate)
  const appraisals = Array.isArray(appraisalMaterials)
    ? appraisalMaterials.map(material => `- ${material.text}`).join('\n')
    : rawAppraisals
      .map(item => `- ${item.label}（${item.valence}，能量 ${item.energy}，注意力 ${item.attention}）：${item.event}；${item.why}`)
      .join('\n')
  const result = await llm.call({
    runId, stage: 'emotion', system: prompts.systems.emotion,
    input: composeEmotionInput(config, { currentMood, appraisals }), maxTokens: 600, timeoutMs: 30_000,
    signal: controller.signal,
  })
  const sourceIds = Array.isArray(appraisalMaterials)
    ? appraisalMaterials.map(material => material.id)
    : rawAppraisals.map(item => item.id)
  if (!result.ok) {
    return {
      stage: 'emotion', target: 'state/mood.json', status: 'failed', decision: null,
      artifact: null, sourceIds, error: result.code, usage: result.usage,
    }
  }
  const parsed = parseJsonOutput(result.text)
  if (!parsed.ok) {
    return {
      stage: 'emotion', target: 'state/mood.json', status: 'failed', decision: null,
      artifact: null, sourceIds, error: `JSON: ${parsed.error}`, usage: result.usage,
    }
  }
  const emotion = validateEmotion(parsed.value)
  if (!emotion.ok) {
    return {
      stage: 'emotion', target: 'state/mood.json', status: 'failed', decision: null,
      artifact: null, sourceIds, error: emotion.error, usage: result.usage,
    }
  }
  if (emotion.update) applyEmotionUpdate(config, emotion, nowMs)
  return {
    stage: 'emotion', target: 'state/mood.json', status: 'ok',
    decision: emotion.update ? 'UPDATE' : 'NO_UPDATE',
    artifact: null, sourceIds, error: null, usage: result.usage,
  }
}

export async function runDiary({ config, llm, runId, runDate, controller, nowMs, materials, materialsText, soulText, recentText, outingSuffix, prompts }) {
  const spec = prompts.specs.diary
  const relative = `diary/${runDate}.md`
  const target = withinHome(relative, config)
  if (readTextIfExists(target)) {
    return {
      stage: 'diary', target: relative, status: 'skipped', decision: null,
      artifact: null, sourceIds: [], error: null, usage: null, reason: 'diary-exists',
    }
  }
  const sourceIds = materials.filter(material => ['chat', 'outing', 'note'].includes(material.kind)).map(material => material.id)
  const sourceText = materialsText + outingSuffix
  let lastError = null
  let usage = null
  let input = composeDiaryInput(config, {
    soul: soulText,
    mood: readMood(config, nowMs),
    materialsText: sourceText,
    recent: recentText,
    date: runDate,
    criteria: spec.criteria,
    context: spec.context,
  })
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await llm.call({
      runId, stage: 'diary', system: prompts.systems.diary, input,
      maxTokens: spec.maxTokens, timeoutMs: 120_000, signal: controller.signal,
    })
    usage = result.usage ?? usage
    if (!result.ok) {
      return {
        stage: 'diary', target: relative, status: 'failed', decision: null,
        artifact: null, sourceIds, error: result.code, usage,
      }
    }
    const validated = validateWriting(result.text, { cap: spec.cap })
    if (validated.ok) {
      writeAtomic(target, validated.text + '\n')
      return {
        stage: 'diary', target: relative, status: 'ok', decision: 'UPDATE',
        artifact: relative, sourceIds, error: null, usage,
      }
    }
    lastError = validated.error
    input = `${input}\n\n上一次输出不合格：${validated.error}。请只输出日记正文。`
  }
  return {
    stage: 'diary', target: relative, status: 'failed', decision: null,
    artifact: null, sourceIds, error: lastError, usage,
  }
}

/** self 写入前保留旧版本，最多 30 份。 */
function archiveSelf(config, previous, nowMs) {
  if (!String(previous ?? '').trim()) return
  try {
    const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-')
    const relative = `self/history/${stamp}.md`
    writeAtomic(withinHome(relative, config), previous)
    const directory = resolve(config.taHome, 'self/history')
    const names = readdirSync(directory).filter(name => name.endsWith('.md')).sort()
    for (const name of names.slice(0, Math.max(0, names.length - 30))) {
      try {
        unlinkSync(resolve(directory, name))
      } catch {
        /* 清理失败留给下次 */
      }
    }
  } catch {
    /* 历史归档失败不阻塞写入 */
  }
}

/**
 * 两段式更新一个目标文件。
 * 判断失败/写作失败都保留旧文件；只有成功落盘才返回 artifact。
 */
export async function updateTarget({
config, llm, spec, materials, soulValue, recentText, materialsText, runId, runDate, controller, nowMs, prompts,
}) {
  const relative = spec.path
  const target = withinHome(relative, config)
  const current = readTextIfExists(target) ?? ''
  const sourceIds = materials.map(material => material.id)
  const stageSpec = { ...spec, soulValue }
  let usage = null
  let judgment = null
  let lastError = null
  let input = composeJudgmentInput(config, `review.${spec.stage}.judgment`, {
    spec: stageSpec, current, materialsText, soulValue,
  })

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await llm.call({
      runId, stage: `${spec.stage}:judgment`, system: prompts.systems.judgment, input,
      maxTokens: spec.maxTokens, timeoutMs: 60_000, signal: controller.signal,
    })
    usage = result.usage ?? usage
    if (!result.ok) {
      return {
        stage: spec.stage, target: relative, status: 'failed', decision: null,
        artifact: null, sourceIds, error: result.code, usage,
      }
    }
    const parsed = parseJsonOutput(result.text)
    if (parsed.ok) {
      const validated = validateDecision(parsed.value)
      if (validated.ok) {
        judgment = validated
        break
      }
      lastError = validated.error
    } else {
      lastError = `JSON: ${parsed.error}`
    }
    input = `${input}\n\n上一次输出不是合法 JSON：${lastError}。请只输出 JSON 对象。`
  }
  if (!judgment) {
    return {
      stage: spec.stage, target: relative, status: 'failed', decision: null,
      artifact: null, sourceIds, error: lastError, usage,
    }
  }
  if (judgment.decision === 'NO_UPDATE') {
    return {
      stage: spec.stage, target: relative, status: 'ok', decision: 'NO_UPDATE',
      artifact: null, sourceIds, error: null, usage,
    }
  }

  const materialsContext = spec.stage === 'self'
    ? `当前 RECENT：\n${recentText || '（空）'}\n\n最近素材：\n${materialsText}`
    : spec.stage === 'user'
      ? `对方明确表达与待纠正内容：\n${materialsText}`
      : `SOUL 价值段：\n${soulValue}\n\n最近素材：\n${materialsText}`
  let writingInput = composeWritingInput(config, `review.${spec.stage}.writing`, {
    spec, current, decision: judgment, context: spec.context, materialsContext,
  })
  let lastWritingError = null
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await llm.call({
      runId, stage: `${spec.stage}:writing`, system: prompts.systems.writing, input: writingInput,
      maxTokens: spec.maxTokens, timeoutMs: 120_000, signal: controller.signal,
    })
    usage = result.usage ?? usage
    if (!result.ok) {
      return {
        stage: spec.stage, target: relative, status: 'failed', decision: judgment.decision,
        artifact: null, sourceIds, error: result.code, usage,
      }
    }
    const validated = validateWriting(result.text, { cap: spec.cap, headings: spec.headings })
    if (validated.ok) {
      writeAtomic(target, validated.text + '\n')
      return {
        stage: spec.stage, target: relative, status: 'ok', decision: judgment.decision,
        artifact: relative, sourceIds, error: null, usage,
      }
    }
    lastWritingError = validated.error
    writingInput = `${writingInput}\n\n上一次输出不合格：${validated.error}。请只输出目标文件的完整正文。`
  }
  return {
    stage: spec.stage, target: relative, status: 'failed', decision: judgment.decision,
    artifact: null, sourceIds, error: lastWritingError, usage,
  }
}
