#!/usr/bin/env node
/**
 * 开发调试脚本：用真实家的副本导出请求，或在隔离目录里调用一次真实模型。
 *
 * 这不是产品功能：不写正式 state、不消费关键词、不计出门次数、不推进游标、
 * 不发消息、不写正式记录。输出只写到 --out 指定的 debug 目录。
 *
 * 用法：
 *   node scripts/debug-task.mjs --task diary --snapshot /tmp/ta-home --preview
 *   node scripts/debug-task.mjs --task review --step recent --snapshot /tmp/ta-home --run
 *
 * --run 使用 OpenAI 兼容 /chat/completions：
 *   DSH_DEBUG_BASE_URL=https://api.deepseek.com
 *   DSH_DEBUG_API_KEY=...
 *   DSH_DEBUG_MODEL=deepseek-chat
 * 也可以显式传 --base-url / --model；API key 只从环境变量读取。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { resolve, join, relative, sep } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import { isTaHome } from '../src/host/settings/home.js'
import { readTaskPreview } from '../src/host/tasks/preview.js'
import { readTaskProfile, selectTaskMaterials } from '../src/host/tasks/profiles.js'
import { getTaskDefinition } from '../src/host/tasks/registry.js'
import { readReviewPromptPack } from '../src/host/maintenance/review-prompts.js'
import { readCore } from '../src/host/maintenance/stages.js'
import { collectAllMaterials, formatMaterialsForPrompt } from '../src/host/maintenance/collect.js'
import { readConsumption } from '../src/host/maintenance/consumption.js'
import { readSessionCursors } from '../src/host/maintenance/cursors.js'
import {
  composeDiaryInput, composeEmotionInput, composeJudgmentInput, composeWritingInput,
} from '../src/host/tasks/review-compose.js'
import { soulValueSection } from '../src/host/maintenance/prompts.js'
import { readMood } from '../src/host/state/index.js'
import {
  parseJsonOutput, validateDecision, validateEmotion, validateWriting,
} from '../src/host/maintenance/llm.js'
import { imModeFor } from '../src/host/settings/im.js'
import { todayText } from '../src/host/storage/index.js'
import { calculateCost, loadPricing } from '../src/host/usage/pricing.js'
import { describeTaTools } from '../src/host/tools/index.js'

const TASKS = new Set(['chat', 'review', 'diary', 'workspace', 'outing'])
const RUN_TASKS = new Set(['review', 'diary'])
const STEPS = {
  chat: ['user', 'heartbeat', 'say'],
  review: ['emotion', 'recent', 'self', 'user'],
  diary: ['diary'],
  workspace: ['jurisdiction'],
  outing: ['given', 'random', 'deepen'],
}

function usage() {
  console.log(`用法：node scripts/debug-task.mjs --task <${[...TASKS].join('|')}> --snapshot <TA_HOME 副本> [--step <id>] [--preview|--run] [--out <dir>]
       [--base-url <url>] [--model <id>] [--timezone <IANA>]

  --preview   只导出生产 composer 拼装的请求、工具意图和素材（默认）
  --run       调一次真实模型；只支持 review / diary，输出到 debug 目录
  --snapshot  必须是真实家的副本；脚本只读它，不改正式 state
  --out       默认 debug/<时间>-<task>-<step>；不能位于 snapshot 内

  --run 环境变量：DSH_DEBUG_API_KEY、DSH_DEBUG_BASE_URL、DSH_DEBUG_MODEL`)
}

function parseArgs(argv) {
  const options = { preview: false, run: false }
  const takes = new Set(['task', 'snapshot', 'step', 'out', 'base-url', 'model', 'timezone'])
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (item === '--help' || item === '-h') return { help: true }
    if (item === '--preview') { options.preview = true; continue }
    if (item === '--run') { options.run = true; continue }
    const match = /^--([^=]+)(?:=(.*))?$/.exec(item)
    if (!match) throw new Error(`未知参数：${item}`)
    const name = match[1]
    if (!takes.has(name)) throw new Error(`未知参数：--${name}`)
    const value = match[2] ?? argv[++index]
    if (value === undefined || value === '') throw new Error(`--${name} 缺少值`)
    options[name] = value
  }
  if (options.preview && options.run) throw new Error('--preview 与 --run 不能同时使用')
  if (options.help) return options
  if (!options.task) throw new Error('缺少 --task')
  if (!TASKS.has(options.task)) throw new Error(`--task 只能是 ${[...TASKS].join(' / ')}`)
  if (!options.snapshot) throw new Error('缺少 --snapshot')
  return { ...options, mode: options.run ? 'run' : 'preview' }
}

function snapshotTree(root) {
  const result = {}
  const walk = (current, prefix) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path, name)
      else {
        const stat = statSync(path)
        result[name] = `${stat.mtimeMs}:${stat.size}`
      }
    }
  }
  walk(root, '')
  return result
}

function ensureOutside(snapshot, output) {
  const rel = relative(resolve(snapshot), resolve(output))
  if (rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep))) {
    throw new Error('--out 不能位于 snapshot 内；调试输出必须和只读快照分开')
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

async function collectPools(config, runDate) {
  const base = await collectAllMaterials({
    config,
    query: undefined,
    cursors: readSessionCursors(config),
    consumption: readConsumption(config),
    runDate,
    imMode: imModeFor(config),
    windowDays: 1,
    useCursors: true,
    advanceCursors: false,
    weekly: false,
  })
  const wide = await collectAllMaterials({
    config,
    query: undefined,
    cursors: readSessionCursors(config),
    consumption: readConsumption(config),
    runDate,
    imMode: imModeFor(config),
    windowDays: 7,
    useCursors: true,
    advanceCursors: false,
    weekly: false,
  })
  return { base, wide }
}

function reviewWritingContext(spec, { recentText, materialsText, soulValue }) {
  if (spec.stage === 'self') return `当前 RECENT：\n${recentText || '（空）'}\n\n最近素材：\n${materialsText}`
  if (spec.stage === 'user') return `对方明确表达与待纠正内容：\n${materialsText}`
  return `SOUL 价值段：\n${soulValue}\n\n最近素材：\n${materialsText}`
}

function callShape({ stage, system, input, maxTokens }) {
  return {
    stage,
    system,
    messages: [{ role: 'user', content: input }],
    maxTokens,
  }
}

async function callOpenAi(call, { config, baseUrl, model }) {
  const key = process.env.DSH_DEBUG_API_KEY
  if (!key) throw new Error('缺少 DSH_DEBUG_API_KEY；--run 不会使用正式维护凭据')
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/chat/completions`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 180_000)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: call.system },
          ...call.messages.map(message => ({ role: message.role, content: message.content })),
        ],
        max_tokens: call.maxTokens,
        temperature: 0,
        stream: false,
      }),
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`模型请求失败 HTTP ${response.status}: ${text.slice(0, 500)}`)
    let payload
    try { payload = JSON.parse(text) } catch { throw new Error(`模型返回不是 JSON：${text.slice(0, 300)}`) }
    const output = payload?.choices?.[0]?.message?.content
    if (typeof output !== 'string') throw new Error('模型返回缺少 choices[0].message.content')
    const finishReason = payload?.choices?.[0]?.finish_reason ?? null
    const usage = payload?.usage ?? {}
    const tokens = {
      uncachedInput: Number(usage.prompt_cache_miss_tokens ?? usage.prompt_tokens) || 0,
      cacheRead: Number(usage.prompt_cache_hit_tokens) || 0,
      cacheWrite: 0,
      output: Number(usage.completion_tokens) || 0,
    }
    const costCny = calculateCost(tokens, model, loadPricing(config))
    return { text: output, tokens, costCny, model, finishReason, rawUsage: usage }
  } finally {
    clearTimeout(timer)
  }
}

function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

function renderRequest(call) {
  return [
    `## ${call.stage}`,
    '',
    '### system',
    '',
    '```text',
    call.system,
    '```',
    '',
    ...call.messages.map((message, index) => [
      `### ${message.role} #${index + 1}`,
      '',
      '```text',
      message.content,
      '```',
      '',
    ].join('\n')),
    `maxTokens: ${call.maxTokens}`,
    '',
  ].join('\n')
}

async function buildCalls(config, task, step, runDate) {
  const pack = readReviewPromptPack(config)
  const soulText = readCore(config, 'SOUL.md')
  const recentText = readCore(config, 'RECENT-MEMORY.md')
  const soulValue = soulValueSection(soulText)
  const pools = await collectPools(config, runDate)
  const poolFor = profile => (profile.timeRange === 'day' ? pools.base.materials : pools.wide.materials)
  const materialIds = materials => materials.map(material => material.id)

  if (task === 'diary') {
    const profile = readTaskProfile(config, 'diary').profile
    const materials = selectTaskMaterials(config, 'diary', poolFor(profile), { runDate, profile })
    const composed = composeDiaryInput(config, {
      soul: soulText,
      mood: readMood(config),
      materialsText: formatMaterialsForPrompt(materials),
      recent: recentText,
      date: runDate,
      criteria: pack.specs.diary.criteria,
      context: pack.specs.diary.context,
      materialIds: materialIds(materials),
    })
    if (composed.usedMaterialIds.length === 0) {
      throw new Error('没有素材进入日记请求；正式运行会跳过，debug 不生成空日记')
    }
    return {
      calls: [callShape({
        stage: 'diary:writing',
        system: pack.systems.diary,
        input: composed.text,
        maxTokens: pack.specs.diary.maxTokens,
      })],
      usedMaterialIds: composed.usedMaterialIds,
      warnings: pools.base.warnings ?? [],
    }
  }

  if (task === 'review' && step === 'emotion') {
    const profile = readTaskProfile(config, 'review.emotion').profile
    const materials = selectTaskMaterials(config, 'review.emotion', poolFor(profile), { runDate, profile })
    const appraisals = materials.map(material => `- ${material.text}`).join('\n')
    const composed = composeEmotionInput(config, {
      currentMood: readMood(config),
      appraisals,
      materialIds: materialIds(materials),
    })
    if (composed.usedMaterialIds.length === 0) {
      throw new Error('没有素材进入情绪请求；正式运行会跳过')
    }
    return {
      calls: [callShape({
        stage: 'emotion',
        system: pack.systems.emotion,
        input: composed.text,
        maxTokens: 600,
      })],
      usedMaterialIds: composed.usedMaterialIds,
      warnings: pools.base.warnings ?? [],
    }
  }

  if (task === 'review') {
    const profile = readTaskProfile(config, `review.${step}`).profile
    const materials = selectTaskMaterials(config, `review.${step}`, poolFor(profile), { runDate, profile })
    const spec = pack.specs[step]
    const current = readCore(config, spec.path)
    const materialsText = formatMaterialsForPrompt(materials)
    const judgment = composeJudgmentInput(config, `review.${step}.judgment`, {
      spec: { ...spec, soulValue },
      current,
      materialsText,
      soulValue,
      materialIds: materialIds(materials),
    })
    if (judgment.usedMaterialIds.length === 0) {
      throw new Error('没有素材进入判断请求；正式运行会跳过该目标')
    }
    return {
      judgment: {
        call: callShape({
          stage: `${step}:judgment`,
          system: pack.systems.judgment,
          input: judgment.text,
          maxTokens: spec.maxTokens,
        }),
        usedMaterialIds: judgment.usedMaterialIds,
      },
      writing: {
        spec,
        current,
        materials,
        materialsText,
        recentText,
        soulValue,
      },
      warnings: pools.base.warnings ?? [],
    }
  }

  throw new Error(`--run 暂不支持 task=${task}；外出/辖区只做 --preview`)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) { usage(); return }
  const snapshot = resolve(options.snapshot)
  if (!existsSync(snapshot) || !statSync(snapshot).isDirectory()) throw new Error(`snapshot 不存在：${snapshot}`)
  if (!isTaHome(snapshot)) throw new Error('snapshot 不是 TA 家；请复制真实家后再运行')
  const config = normalizeConfig({
    taHome: snapshot,
    timezone: options.timezone || 'Asia/Shanghai',
  })
  const task = options.task
  const step = options.step || (task === 'review' ? 'recent' : (task === 'outing' ? 'given' : (task === 'workspace' ? 'jurisdiction' : (task === 'chat' ? 'user' : 'diary'))))
  if (!STEPS[task]?.includes(step)) throw new Error(`--step 只能是 ${STEPS[task].join(' / ')}`)
  if (options.mode === 'run' && !RUN_TASKS.has(task)) {
    throw new Error('--run 只支持 review / diary；外出、辖区与普通会话先用 --preview 导出请求和工具意图')
  }
  const output = resolve(options.out || join('debug', `${stamp()}-${task}-${step}`))
  ensureOutside(snapshot, output)
  mkdirSync(output, { recursive: true })
  const before = snapshotTree(snapshot)
  const runDate = todayText(config)
  const errors = []
  const written = []

  const host = {
    config,
    ctx: { get: () => undefined },
    logger: { warn: message => errors.push(String(message)) },
  }
  const preview = await readTaskPreview(host, task, { step })
  if (!preview) throw new Error(`未知任务：${task}`)
  writeJson(join(output, 'preview.json'), preview)
  written.push('preview.json')

  const taskDefinition = getTaskDefinition(task)
  const toolCatalog = (() => {
    try {
      const all = describeTaTools(config)
      if (task === 'chat') return all
      return all.filter(tool => taskDefinition.tools.includes(tool.name))
    } catch (error) {
      errors.push(`工具目录读取失败：${error?.message ?? error}`)
      return []
    }
  })()
  writeJson(join(output, 'tools.json'), toolCatalog)
  written.push('tools.json')

  const usageReport = {
    mode: options.mode,
    model: options.model || process.env.DSH_DEBUG_MODEL || 'deepseek-chat',
    calls: [],
    totalCostCny: 0,
    note: '调试调用费用单独记录，不写入正式 usage 账本，也不混入正式运行预算。',
  }

  if (options.mode === 'run') {
    const built = await buildCalls(config, task, step, runDate)
    const model = options.model || process.env.DSH_DEBUG_MODEL || 'deepseek-chat'
    const baseUrl = options['base-url'] || process.env.DSH_DEBUG_BASE_URL || 'https://api.deepseek.com'
    const calls = built.judgment ? [built.judgment.call] : built.calls
    const requestText = [
      '# debug request',
      '',
      `- snapshot: ${snapshot}`,
      `- task: ${task}`,
      `- step: ${step}`,
      `- model: ${model}`,
      `- runDate: ${runDate}`,
      `- usedMaterialIds: ${(built.usedMaterialIds ?? built.judgment?.usedMaterialIds ?? []).join(', ') || '（无）'}`,
      '',
      ...calls.map(renderRequest),
    ].join('\n')
    writeFileSync(join(output, 'request.md'), requestText)
    written.push('request.md')
    if (built.warnings?.length) errors.push(...built.warnings)

    const responses = []
    let decision = null
    for (const [index, call] of calls.entries()) {
      const result = await callOpenAi(call, { config, baseUrl, model })
      const record = {
        call: index + 1,
        stage: call.stage,
        model,
        tokens: result.tokens,
        costCny: result.costCny,
        finishReason: result.finishReason,
        source: 'provider',
      }
      usageReport.calls.push(record)
      if (Number.isFinite(result.costCny)) usageReport.totalCostCny += result.costCny
      responses.push({ stage: call.stage, text: result.text, usage: record, finishReason: result.finishReason })
      if (call.stage.endsWith(':judgment')) {
        const parsed = parseJsonOutput(result.text)
        const validated = parsed.ok ? validateDecision(parsed.value) : { ok: false, error: `JSON: ${parsed.error}` }
        if (!validated.ok) throw new Error(`判断输出不合格：${validated.error}`)
        decision = validated
      }
      if (call.stage === 'emotion') {
        const parsed = parseJsonOutput(result.text)
        const validated = parsed.ok ? validateEmotion(parsed.value) : { ok: false, error: `JSON: ${parsed.error}` }
        if (!validated.ok) throw new Error(`情绪输出不合格：${validated.error}`)
      }
    }

    if (built.judgment) {
      if (decision?.decision === 'NO_UPDATE') {
        responses.push({
          stage: 'writing:skipped',
          text: '判断为 NO_UPDATE，按计划不进入写作。',
          usage: null,
        })
      } else {
        const spec = built.writing.spec
        const materialsContext = reviewWritingContext(spec, built.writing)
        const writing = composeWritingInput(config, `review.${step}.writing`, {
          spec,
          current: built.writing.current,
          decision,
          context: spec.context,
          materialsContext,
          materialIds: built.writing.materials.map(material => material.id),
        })
        const call = callShape({
          stage: `${step}:writing`,
          system: packSystem(config, 'writing'),
          input: writing.text,
          maxTokens: spec.maxTokens,
        })
        writeFileSync(join(output, 'request.md'), `${requestText}\n${renderRequest(call)}`)
        const result = await callOpenAi(call, { config, baseUrl, model })
        const record = {
          call: usageReport.calls.length + 1,
          stage: call.stage,
          model,
          tokens: result.tokens,
          costCny: result.costCny,
          finishReason: result.finishReason,
          source: 'provider',
        }
        usageReport.calls.push(record)
        if (Number.isFinite(result.costCny)) usageReport.totalCostCny += result.costCny
        const validated = validateWriting(result.text, { cap: spec.cap, headings: spec.headings })
        if (!validated.ok) errors.push(`写作输出不合格：${validated.error}`)
        responses.push({ stage: call.stage, text: result.text, usage: record, finishReason: result.finishReason })
      }
    }

    if (task === 'diary') {
      const validated = validateWriting(responses[0].text, { cap: readReviewPromptPack(config).specs.diary.cap })
      if (!validated.ok) errors.push(`日记输出不合格：${validated.error}`)
    }

    writeFileSync(join(output, 'response.md'), responses.map(item => [
      `## ${item.stage}`,
      '',
      `finish: ${item.finishReason ?? 'unknown'}`,
      '',
      '```text',
      item.text,
      '```',
      '',
    ].join('\n')).join('\n'))
    written.push('response.md')
  } else {
    writeFileSync(join(output, 'request.md'), [
      '# debug request（只读导出）',
      '',
      `- snapshot: ${snapshot}`,
      `- task: ${task}`,
      `- step: ${step}`,
      `- runDate: ${runDate}`,
      '- 本模式不调用模型，只导出生产 composer 的当前拼装。',
      '',
      '## sections',
      '',
      ...(preview.sections ?? []).map(item => `### ${item.role} · ${item.kind ?? ''} · ${item.source ?? ''}\n\n\`\`\`text\n${item.text}\n\`\`\`\n`),
      '## stages',
      '',
      ...(preview.stages ?? []).flatMap(stage => [
        `### ${stage.id} · ${stage.status}`,
        '',
        ...(stage.sections ?? []).map(item => `#### ${item.role} · ${item.kind ?? ''} · ${item.source ?? ''}\n\n\`\`\`text\n${item.text}\n\`\`\`\n`),
      ]),
      '## warnings',
      '',
      ...(preview.warnings ?? []).map(item => `- ${item}`),
      '## omissions',
      '',
      ...(preview.omissions ?? []).map(item => `- ${item}`),
    ].join('\n'))
    written.push('request.md')
  }

  writeJson(join(output, 'usage.json'), usageReport)
  written.push('usage.json')
  writeFileSync(join(output, 'errors.log'), errors.length ? errors.join('\n') + '\n' : '')
  written.push('errors.log')
  writeJson(join(output, 'meta.json'), {
    snapshot,
    task,
    step,
    mode: options.mode,
    generatedAt: new Date().toISOString(),
    runDate,
    files: written,
  })

  const after = snapshotTree(snapshot)
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    writeFileSync(join(output, 'errors.log'), `${errors.join('\n')}\n快照在调试期间被修改；这不是预期行为。\n`)
    throw new Error('快照在调试期间被修改，已保留 debug 输出供排查')
  }
  console.log(`debug 输出：${output}`)
  console.log(`模式：${options.mode} · 任务：${task} / ${step}`)
  if (options.mode === 'run') console.log(`模型费用：¥${usageReport.totalCostCny.toFixed(6)}（只记在 debug/usage.json）`)
  if (errors.length) console.log(`有 ${errors.length} 条警告，见 errors.log`)
}

function packSystem(config, phase) {
  return readReviewPromptPack(config).systems[phase]
}

main().catch(error => {
  console.error(`debug 失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
