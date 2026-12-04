/**
 * 维护引擎：插件内定时器 + 单日单次主运行 + 失败有界重试。
 *
 * 阶段顺序：collect → emotion → diary → recent（→ self → user 周更）→ finalize。
 * 每个阶段独立 try/catch；只有 ok 的 artifact 才写消费账本；
 * lastSuccessDate 只在所有必跑阶段 ok/skipped 时写。
 */

import { readdirSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  localDateText, readTextIfExists, startOfLocalDay, withinHome, writeAtomic, zonedIso,
} from '../storage.js'
import {
  addNote, applyEmotionUpdate, appraisalCountForDay, readAppraisals, readMood, readOutingActive,
} from '../life.js'
import { calculateCost, loadPricing } from '../usage/pricing.js'
import { imModeFor } from '../settings/im.js'
import { readMigrationState } from '../settings/migration.js'
import { collectAllMaterials, formatMaterialsForPrompt } from './collect.js'
import { readConsumption, writeConsumption, markConsumed } from './consumption.js'
import { readSessionCursors, writeSessionCursors } from './cursors.js'
import { acquireMaintenanceLock, releaseMaintenanceLock } from './lock.js'
import { MaintenanceLlm, parseJsonOutput, validateDecision, validateEmotion, validateWriting } from './llm.js'
import {
  DIARY_SYSTEM, EMOTION_SYSTEM, JUDGMENT_SYSTEM, TARGET_SPECS, WRITING_SYSTEM,
  diaryPrompt, emotionPrompt, judgmentPrompt, soulValueSection, writingPrompt,
} from './prompts.js'
import {
  beginRun, evaluateMaintenance, finishRun, markWeeklyResult, readMaintenanceState, runIdFor,
  weeklyDue, writeMaintenanceState,
} from './state.js'
import { appendRun } from './runs.js'

const HOUR_MS = 3_600_000
export const DEFAULT_TICK_MS = 60_000
export const DEFAULT_OUTING_WAIT_MS = 10 * 60_000
export const DEFAULT_OUTING_POLL_MS = 15_000
const SELF_HISTORY_LIMIT = 30

function emptyUsage() {
  return { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, costCny: 0 }
}

function addUsage(total, usage, config, model) {
  if (!usage) return total
  total.uncachedInput += usage.uncachedInput ?? 0
  total.cacheRead += usage.cacheRead ?? 0
  total.cacheWrite += usage.cacheWrite ?? 0
  total.output += usage.output ?? 0
  const cost = calculateCost(total, model, loadPricing(config))
  total.costCny = typeof cost === 'number' ? cost : 0
  return total
}

function stageUsage(result) {
  return result?.usage ?? null
}

function sleep(ms) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, Math.max(0, ms)))
}

export class MaintenanceEngine {
  constructor({
    ctx, config, logger,
    tickIntervalMs = DEFAULT_TICK_MS,
    outingWaitMs = DEFAULT_OUTING_WAIT_MS,
    outingPollMs = DEFAULT_OUTING_POLL_MS,
    now = () => Date.now(),
    llm = null,
  } = {}) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.intervalMs = tickIntervalMs
    this.outingWaitMs = outingWaitMs
    this.outingPollMs = outingPollMs
    this.now = now
    this.timer = null
    this.running = null
    this.controller = null
    this.llm = llm ?? new MaintenanceLlm({ ctx, config, logger })
    this.unavailableLoggedAt = 0
  }

  start() {
    if (this.timer) return
    const timer = setInterval(() => {
      void this.tick().catch(cause => this.warn(`维护检查失败：${describe(cause)}`))
    }, this.intervalMs)
    timer.unref?.()
    this.timer = timer
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    try {
      this.controller?.abort()
    } catch {
      /* abort is best effort */
    }
  }

  /** 供转生/删旧家前等待：返回当前运行结束的 promise。 */
  whenIdle() {
    return this.running ?? Promise.resolve(null)
  }

  isRunning() {
    return Boolean(this.running)
  }

  warn(message) {
    try {
      this.logger?.warn?.(`[dsh-ta] ${message}`)
    } catch {
      /* logging must never break maintenance */
    }
  }

  status() {
    const state = readMaintenanceState(this.config)
    return {
      enabled: this.config.maintenanceEnabled === true,
      time: this.config.maintenanceTime,
      weeklyDay: this.config.weeklyDay,
      weeklyUpdateEnabled: this.config.weeklyUpdateEnabled === true,
      running: this.isRunning(),
      lastSuccessDate: state.lastSuccessDate,
      nextRetryAt: state.nextRetryAt,
      consecutiveFailures: state.consecutiveFailures,
      currentRun: state.currentRun,
      lastRun: state.lastRun,
      weekly: state.weekly,
    }
  }

  /** 每分钟检查一次；到点才真正启动。 */
  async tick(nowMs = this.now()) {
    if (this.isRunning()) return { skipped: 'running' }
    if (this.config.maintenanceEnabled !== true) return { skipped: 'disabled' }
    const migration = readMigrationState(this.config)
    // 旧家升级：旧 USER.md 未确认迁移前不自动跑维护，避免按旧语义写四件套。
    if (migration.legacyUserPresent === true && migration.legacyUserConfirmed !== true) {
      return { skipped: 'legacy-confirm-pending' }
    }
    const state = readMaintenanceState(this.config)
    const evaluation = evaluateMaintenance(state, this.config, nowMs)
    if (!evaluation.due) return { skipped: evaluation.reason, evaluation }
    return this.runNow({ nowMs, reason: 'schedule', evaluation })
  }

  /** 手动/定时触发：立刻返回 { started, runId }，运行在后台继续。 */
  runNow({ nowMs = this.now(), reason = 'manual', evaluation } = {}) {
    if (this.isRunning()) return { started: false, reason: 'running' }
    const selection = this.llm.available()
    if (!selection) {
      if (nowMs - this.unavailableLoggedAt > HOUR_MS) {
        this.unavailableLoggedAt = nowMs
        this.warn('没有可用的默认模型，本次维护跳过')
      }
      return { started: false, reason: 'llm-unavailable' }
    }
    const runDate = evaluation?.runDate ?? localDateText(this.config, nowMs)
    const runId = runIdFor(this.config, nowMs)
    const promise = this.execute({ runId, runDate, nowMs, reason })
    this.running = promise
    void promise.finally(() => {
      if (this.running === promise) this.running = null
    })
    return { started: true, runId, runDate }
  }

  /**
   * 完整运行。所有失败都落到 runs.jsonl 与 maintenance-state，不向上抛。
   */
  async execute({ runId, runDate, nowMs, reason }) {
    const config = this.config
    const controller = new AbortController()
    this.controller = controller
    const startedAt = zonedIso(config, nowMs)
    const run = {
      runId,
      runDate,
      reason,
      startedAt,
      finishedAt: null,
      window: { from: zonedIso(config, startOfLocalDay(config, runDate)), to: startedAt },
      materials: [],
      stages: [],
      artifacts: [],
      usage: emptyUsage(),
      model: this.llm.selection?.model ?? null,
      status: 'failed',
    }
    const lock = acquireMaintenanceLock(config, { runId, runDate, nowMs })
    if (!lock.acquired) {
      this.warn(`维护锁被占用（${lock.reason ?? 'held'}），本次跳过`)
      return { runId, skipped: 'locked', reason: lock.reason }
    }
    let state = readMaintenanceState(config)
    beginRun(config, state, { runId, runDate, nowMs })
    writeMaintenanceState(config, state)
    const consumption = readConsumption(config)
    let consumptionDirty = false
    let collection = null
    const addStage = stage => {
      run.stages.push(stage)
      addUsage(run.usage, stageUsage(stage), config, run.model)
      if (stage.status === 'ok' && typeof stage.artifact === 'string' && stage.artifact) {
        run.artifacts.push(stage.artifact)
        if (!consumptionDirty) consumptionDirty = true
        for (const materialId of Array.isArray(stage.sourceIds) ? stage.sourceIds : []) {
          markConsumed(consumption, materialId, stage.artifact, { runId, at: zonedIso(config, this.now()) })
        }
      }
      return stage
    }

    let collectFailed = false
    try {
      const outingNote = await this.waitForOuting(controller.signal)
      const weeklyState = weeklyDue(state, config, nowMs)
      const weeklyPlanned = weeklyState.due === true
      const imMode = imModeFor(config)
      try {
        collection = await collectAllMaterials({
          config,
          query: this.ctx?.get?.('sessionQuery'),
          cursors: readSessionCursors(config),
          consumption,
          nowMs,
          runDate,
          imMode,
          weekly: weeklyPlanned,
          remeTopics: weeklyPlanned ? this.remeTopics() : [],
          logger: this.logger,
        })
        run.materials = collection.materials.map(material => ({
          id: material.id,
          kind: material.kind,
          chars: material.chars,
          consumedFor: material.consumedFor ?? [],
        }))
        addStage({
          stage: 'collect',
          target: null,
          status: 'ok',
          decision: outingNote ?? null,
          artifact: null,
          sourceIds: collection.materials.map(material => material.id),
          error: null,
          usage: null,
          warnings: collection.warnings,
        })
      } catch (error) {
        collectFailed = true
        addStage({
          stage: 'collect', target: null, status: 'failed', decision: null,
          artifact: null, sourceIds: [], error: describe(error), usage: null,
        })
      }

      if (!collectFailed && collection) {
        const materials = collection.materials
        const materialsText = formatMaterialsForPrompt(materials)
        const soulText = this.readCore('SOUL.md')
        const recentText = this.readCore('RECENT-MEMORY.md')
        const soulValue = soulValueSection(soulText)
        const outingSuffix = outingNote ? '\n注意：辖区 outing 尚未结束，今天出门记录可能不完整。' : ''

        // emotion：只有当天有 appraisal 才跑
        if (appraisalCountForDay(config, runDate) > 0) {
          addStage(await this.runEmotion({ runId, runDate, controller, nowMs }))
        } else {
          addStage({
            stage: 'emotion', target: 'state/mood.json', status: 'skipped', decision: null,
            artifact: null, sourceIds: [], error: null, usage: null, reason: 'no-appraisal',
          })
        }

        // diary：有当天素材才跑
        const diaryMaterials = materials.filter(material => ['chat', 'outing', 'note'].includes(material.kind))
        if (diaryMaterials.length > 0) {
          addStage(await this.runDiary({
            runId, runDate, controller, nowMs, materials, materialsText, soulText, recentText, outingSuffix,
          }))
        } else {
          addStage({
            stage: 'diary', target: `diary/${runDate}.md`, status: 'skipped', decision: null,
            artifact: null, sourceIds: [], error: null, usage: null, reason: 'no-materials',
          })
        }

        // recent：每天判断一次
        addStage(await this.updateTarget({
          spec: TARGET_SPECS.recent,
          materials,
          soulValue,
          recentText,
          materialsText: materialsText + outingSuffix,
          runId,
          runDate,
          controller,
          nowMs,
        }))

        // 周更：self 与 认识/USER，默认关闭
        if (weeklyPlanned) {
          const selfStage = await this.updateTarget({
            spec: TARGET_SPECS.self,
            materials,
            soulValue,
            recentText,
            materialsText,
            runId,
            runDate,
            controller,
            nowMs,
            archiveSelf: true,
          })
          addStage(selfStage)
          const userStage = await this.updateTarget({
            spec: TARGET_SPECS.user,
            materials,
            soulValue,
            recentText,
            materialsText,
            runId,
            runDate,
            controller,
            nowMs,
          })
          addStage(userStage)
          const weeklyOk = selfStage.status !== 'failed' && userStage.status !== 'failed'
          markWeeklyResult(state, { anchor: weeklyState.anchor, success: weeklyOk })
        }
      }
    } catch (error) {
      addStage({
        stage: 'engine', target: null, status: 'failed', decision: null,
        artifact: null, sourceIds: [], error: describe(error), usage: null,
      })
    } finally {
      const finishedAt = zonedIso(config, this.now())
      run.finishedAt = finishedAt
      const anyFailed = run.stages.some(stage => stage.status === 'failed')
      const success = !collectFailed && !anyFailed
      run.status = collectFailed ? 'failed' : (anyFailed ? 'partial' : 'ok')
      try {
        appendRun(config, run)
      } catch (error) {
        this.warn(`runs.jsonl 写入失败：${describe(error)}`)
      }
      if (consumptionDirty) {
        try {
          writeConsumption(config, consumption)
        } catch (error) {
          this.warn(`消费账本写入失败：${describe(error)}`)
        }
      }
      if (success && collection) {
        try {
          writeSessionCursors(config, collection.cursors)
        } catch (error) {
          this.warn(`会话游标写入失败：${describe(error)}`)
        }
      }
      try {
        finishRun(config, state, { runId, runDate, status: run.status, success, nowMs: this.now() })
        writeMaintenanceState(config, state)
        if (state.consecutiveFailures === 3) {
          addNote(config, `维护已经连续失败 ${state.consecutiveFailures} 次，请检查模型与网络。`)
        }
      } catch (error) {
        this.warn(`维护状态写入失败：${describe(error)}`)
      }
      releaseMaintenanceLock(config, runId)
      this.controller = null
    }
    return { runId, runDate, status: run.status, success: run.status === 'ok', stages: run.stages }
  }

  readCore(relative) {
    try {
      return readTextIfExists(withinHome(relative, this.config)) ?? ''
    } catch {
      return ''
    }
  }

  async waitForOuting(signal) {
    const maxWait = Math.max(0, this.outingWaitMs)
    if (!readOutingActive(this.config)) return null
    const deadline = this.now() + maxWait
    while (this.now() < deadline) {
      if (signal?.aborted) return 'outing-active'
      await sleep(Math.min(this.outingPollMs, Math.max(0, deadline - this.now())))
      if (!readOutingActive(this.config)) return null
    }
    return 'outing-active'
  }

  remeTopics() {
    const recent = this.readCore('RECENT-MEMORY.md')
    const headings = recent.split(/\r?\n/)
      .filter(line => /^##\s+/.test(line) && !/截至/.test(line))
      .map(line => line.replace(/^##\s+/, '').trim())
      .filter(Boolean)
      .slice(0, 3)
    const notes = this.readCore('notes/note.md').split(/\r?\n/).filter(Boolean).slice(-3)
    return [...headings, ...notes].slice(0, 3)
  }

  async runEmotion({ runId, runDate, controller, nowMs }) {
    const currentMood = readMood(this.config, nowMs)
    const appraisals = readAppraisals(this.config)
      .filter(item => localDateText(this.config, Date.parse(item.at ?? '')) === runDate)
      .map(item => `- ${item.label}（${item.valence}，能量 ${item.energy}，注意力 ${item.attention}）：${item.event}；${item.why}`)
      .join('\n')
    const result = await this.llm.call({
      runId, stage: 'emotion', system: EMOTION_SYSTEM,
      input: emotionPrompt({ currentMood, appraisals }), maxTokens: 600, timeoutMs: 30_000,
      signal: controller.signal,
    })
    const sourceIds = readAppraisals(this.config)
      .filter(item => localDateText(this.config, Date.parse(item.at ?? '')) === runDate)
      .map(item => item.id)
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
    if (emotion.update) applyEmotionUpdate(this.config, emotion, nowMs)
    return {
      stage: 'emotion', target: 'state/mood.json', status: 'ok',
      decision: emotion.update ? 'UPDATE' : 'NO_UPDATE',
      artifact: null, sourceIds, error: null, usage: result.usage,
    }
  }

  async runDiary({ runId, runDate, controller, nowMs, materials, materialsText, soulText, recentText, outingSuffix }) {
    const spec = TARGET_SPECS.diary
    const relative = `diary/${runDate}.md`
    const target = withinHome(relative, this.config)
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
    let input = diaryPrompt({
      soul: soulText,
      mood: readMood(this.config, nowMs),
      materialsText: sourceText,
      recent: recentText,
      date: runDate,
    })
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await this.llm.call({
        runId, stage: 'diary', system: DIARY_SYSTEM, input,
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

  /**
   * 两段式更新一个目标文件。
   * 判断失败/写作失败都保留旧文件；只有成功落盘才返回 artifact。
   */
  async updateTarget({
    spec, materials, soulValue, recentText, materialsText, runId, runDate, controller, nowMs, archiveSelf = false,
  }) {
    const relative = spec.path
    const target = withinHome(relative, this.config)
    const current = readTextIfExists(target) ?? ''
    const sourceIds = materials.map(material => material.id)
    const stageSpec = { ...spec, soulValue }
    let usage = null
    let judgment = null
    let lastError = null
    let input = judgmentPrompt({ spec: stageSpec, current, materialsText })

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await this.llm.call({
        runId, stage: `${spec.stage}:judgment`, system: JUDGMENT_SYSTEM, input,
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

    const context = spec.stage === 'self'
      ? `当前 RECENT：\n${recentText || '（空）'}\n\n最近素材：\n${materialsText}`
      : spec.stage === 'user'
        ? `对方明确表达与待整合纠正：\n${materialsText}`
        : `SOUL 价值段：\n${soulValue}\n\n最近素材：\n${materialsText}`
    let writingInput = writingPrompt({ spec, current, decision: judgment, context })
    let lastWritingError = null
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await this.llm.call({
        runId, stage: `${spec.stage}:writing`, system: WRITING_SYSTEM, input: writingInput,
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
        if (archiveSelf) this.archiveSelf(current, nowMs)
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

  /** self 写入前保留旧版本，最多 30 份。 */
  archiveSelf(previous, nowMs) {
    if (!String(previous ?? '').trim()) return
    try {
      const stamp = new Date(nowMs).toISOString().replace(/[:.]/g, '-')
      const relative = `self/history/${stamp}.md`
      writeAtomic(withinHome(relative, this.config), previous)
      const directory = resolve(this.config.taHome, 'self/history')
      const names = readdirSync(directory).filter(name => name.endsWith('.md')).sort()
      for (const name of names.slice(0, Math.max(0, names.length - SELF_HISTORY_LIMIT))) {
        try {
          unlinkSync(resolve(directory, name))
        } catch {
          /* 清理失败留给下次 */
        }
      }
    } catch (error) {
      this.warn(`self 历史归档失败：${describe(error)}`)
    }
  }
}

function describe(cause) {
  return cause instanceof Error ? cause.message : String(cause ?? '未知错误')
}
