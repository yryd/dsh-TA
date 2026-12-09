/**
 * 维护引擎：插件内定时器 + 单日单次主运行 + 失败有界重试。
 *
 * 阶段顺序：collect → emotion → diary → recent →（周更 self/认识）→ finalize。
 * 每个阶段独立 try/catch；只有 ok 的 artifact 才写素材使用记录；
 * lastSuccessDate 只在所有必跑阶段 ok/skipped 时写。
 */

import { localDateText, startOfLocalDay, zonedIso } from '../storage/index.js'
import { addNote } from '../state/index.js'
import { calculateCost, loadPricing } from '../usage/pricing.js'
import { imModeFor } from '../settings/im.js'
import { readCore, runDiary, runEmotion, updateTarget, waitForOuting } from './stages.js'
import { collectAllMaterials, formatMaterialsForPrompt } from './collect.js'
import { readConsumption, writeConsumption, markConsumed } from './consumption.js'
import { readSessionCursors, writeSessionCursors } from './cursors.js'
import { acquireMaintenanceLock, releaseMaintenanceLock } from './lock.js'
import { MaintenanceLlm } from './llm.js'
import { soulValueSection } from './prompts.js'
import { readReviewPromptPack } from './review-prompts.js'
import { appendCompletion } from './completions.js'
import {
  beginRun, evaluateMaintenance, finishRun, markWeeklyResult, readMaintenanceState, runIdFor,
  weeklyDue, writeMaintenanceState,
} from './state.js'
import { appendRun } from './runs.js'
import { readTaskProfile, selectTaskMaterials } from '../tasks/profiles.js'

export const REVIEW_TARGETS = ['emotion', 'diary', 'recent', 'self', 'user']
const HOUR_MS = 3_600_000
export const DEFAULT_TICK_MS = 60_000
export const DEFAULT_OUTING_WAIT_MS = 10 * 60_000
export const DEFAULT_OUTING_POLL_MS = 15_000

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


/** 校验手动选择范围；undefined/null 表示完整流程。 */
export function normalizeTargets(targets) {
  if (targets === undefined || targets === null) return null
  if (!Array.isArray(targets)) {
    const error = new Error('targets 必须是数组')
    error.code = 'TARGETS_INVALID'
    throw error
  }
  const unique = new Set()
  for (const target of targets) {
    if (typeof target !== 'string' || !REVIEW_TARGETS.includes(target)) {
      const error = new Error(`不支持的目标：${target}`)
      error.code = 'TARGETS_INVALID'
      throw error
    }
    unique.add(target)
  }
  if (unique.size === 0) {
    const error = new Error('targets 不能为空')
    error.code = 'TARGETS_INVALID'
    throw error
  }
  return REVIEW_TARGETS.filter(target => unique.has(target))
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

  /** 官方 schedule 接管后停掉插件内定时器，但保留引擎供工具/手动运行。 */
  stopTimer() {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = null
  }

  stop() {
    this.stopTimer()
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
    const state = readMaintenanceState(this.config)
    const evaluation = evaluateMaintenance(state, this.config, nowMs)
    if (!evaluation.due) return { skipped: evaluation.reason, evaluation }
    return this.runNow({ nowMs, reason: 'schedule', evaluation })
  }

  /** 手动/定时触发：立刻返回 { started, runId }，运行在后台继续。 */
  runNow({ nowMs = this.now(), reason = 'manual', evaluation, forceProfile = false, triggerSessionId = null, targets = null } = {}) {
    const selectedTargets = normalizeTargets(targets)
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
    const promise = this.execute({ runId, runDate, nowMs, reason, forceProfile, triggerSessionId, targets: selectedTargets })
    this.running = promise
    void promise.finally(() => {
      if (this.running === promise) this.running = null
    })
    return { started: true, runId, runDate, targets: selectedTargets }
  }

  /**
   * 完整运行。所有失败都落到 runs.jsonl 与 maintenance-state，不向上抛。
   */
  async execute({ runId, runDate, nowMs, reason, forceProfile = false, triggerSessionId = null, targets = null }) {
    const config = this.config
    const targeted = Array.isArray(targets) && targets.length > 0
    const controller = new AbortController()
    this.controller = controller
    const startedAt = zonedIso(config, nowMs)
    const run = {
      runId,
      runDate,
      reason,
      targets: targeted ? targets : null,
      startedAt,
      finishedAt: null,
      window: { from: zonedIso(config, startOfLocalDay(config, runDate)), to: startedAt },
      materials: [],
      stages: [],
      artifacts: [],
      usage: emptyUsage(),
      model: this.llm.selection?.model ?? null,
      status: 'failed',
      promptRevision: null,
      promptOverrides: [],
    }
    const lock = acquireMaintenanceLock(config, { runId, runDate, nowMs })
    if (!lock.acquired) {
      this.warn(`维护锁被占用（${lock.reason ?? 'held'}），本次跳过`)
      return { runId, skipped: 'locked', reason: lock.reason }
    }
    let state = readMaintenanceState(config)
    if (!targeted) {
      beginRun(config, state, { runId, runDate, nowMs })
      writeMaintenanceState(config, state)
    }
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
          markConsumed(consumption, materialId, stage.artifact, {
            runId,
            at: zonedIso(config, this.now()),
            step: stage.stage,
            verified: true,
          })
        }
      }
      return stage
    }

    let collectFailed = false
    let prompts = null
    try {
      prompts = readReviewPromptPack(config)
      run.promptRevision = prompts.revision
      run.promptOverrides = prompts.overrides
      const outingNote = await waitForOuting({
        config, now: this.now, maxWaitMs: this.outingWaitMs, pollMs: this.outingPollMs, signal: controller.signal,
      })
      const weeklyState = weeklyDue(state, config, nowMs)
      const weeklyPlanned = targeted
        ? targets.includes('self') || targets.includes('user')
        : (forceProfile === true || weeklyState.due === true)
      const selected = target => !targeted || targets.includes(target)
      const skippedForSelection = (stage, target) => addStage({
        stage,
        target,
        status: 'skipped',
        decision: null,
        artifact: null,
        sourceIds: [],
        error: null,
        usage: null,
        reason: 'not-selected',
      })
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
          weekly: false,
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
        const profiles = {
          emotion: readTaskProfile(config, 'review.emotion')?.profile,
          recent: readTaskProfile(config, 'review.recent')?.profile,
          self: readTaskProfile(config, 'review.self')?.profile,
          user: readTaskProfile(config, 'review.user')?.profile,
          diary: readTaskProfile(config, 'diary')?.profile,
        }
        const needsWide = weeklyPlanned
          || (selected('recent') && profiles.recent?.timeRange !== 'day')
          || (selected('emotion') && profiles.emotion?.timeRange !== 'day')
          || (selected('diary') && profiles.diary?.timeRange !== 'day')
          || (weeklyPlanned && (selected('self') || selected('user')))
        let wideMaterials = materials
        let wideFailed = false
        if (needsWide) {
          try {
            const wide = await collectAllMaterials({
              config,
              query: this.ctx?.get?.('sessionQuery'),
              cursors: collection.cursors,
              consumption,
              nowMs,
              runDate,
              imMode,
              windowDays: 7,
              useCursors: false,
              advanceCursors: false,
              weekly: false,
            })
            wideMaterials = wide.materials
          } catch (error) {
            wideFailed = true
            this.warn(`周更素材收集失败，改用当天素材：${describe(error)}`)
          }
        }
        const poolFor = (key, profile) => profile?.timeRange === 'day' ? materials : wideMaterials
        const recentMaterials = selectTaskMaterials(config, 'review.recent', poolFor('review.recent', profiles.recent), { runDate })
        const diaryMaterials = selectTaskMaterials(config, 'diary', poolFor('diary', profiles.diary), { runDate })
        const recentTextForTarget = formatMaterialsForPrompt(recentMaterials)
        const diaryText = formatMaterialsForPrompt(diaryMaterials)
        const soulText = readCore(config, 'SOUL.md')
        const recentText = readCore(config, 'RECENT-MEMORY.md')
        const soulValue = soulValueSection(soulText)
        const outingSuffix = outingNote ? '\n注意：辖区 outing 尚未结束，今天出门记录可能不完整。' : ''

        // emotion：只有选中窗口内存在 appraisal 素材才跑
        if (!selected('emotion')) {
          skippedForSelection('emotion', 'state/mood.json')
        } else {
          const emotionMaterials = selectTaskMaterials(
            config, 'review.emotion', poolFor('review.emotion', profiles.emotion), { runDate },
          )
          if (emotionMaterials.length === 0) {
            addStage({
              stage: 'emotion', target: 'state/mood.json', status: 'skipped', decision: null,
              artifact: null, sourceIds: [], error: null, usage: null, reason: 'no-materials',
            })
          } else {
            addStage(await runEmotion({
              config, llm: this.llm, runId, runDate, controller, nowMs, prompts,
              appraisalMaterials: emotionMaterials,
            }))
          }
        }

        // diary：有当天素材才跑
        if (!selected('diary')) {
          skippedForSelection('diary', `diary/${runDate}.md`)
        } else if (diaryMaterials.length > 0) {
          addStage(await runDiary({
            config, llm: this.llm, runId, runDate, controller, nowMs,
            materials: diaryMaterials, materialsText: diaryText, soulText, recentText, outingSuffix,
            prompts,
          }))
        } else {
          addStage({
            stage: 'diary', target: `diary/${runDate}.md`, status: 'skipped', decision: null,
            artifact: null, sourceIds: [], error: null, usage: null, reason: 'no-materials',
          })
        }

        // recent：每天判断一次
        if (!selected('recent')) {
          skippedForSelection('recent', prompts.specs.recent.path)
        } else if (recentMaterials.length === 0) {
          addStage({
            stage: 'recent',
            target: prompts.specs.recent.path,
            status: 'skipped',
            decision: null,
            artifact: null,
            sourceIds: [],
            error: null,
            usage: null,
            reason: 'no-materials',
          })
        } else {
          addStage(await updateTarget({
            config, llm: this.llm,
            spec: prompts.specs.recent,
            materials: recentMaterials,
            soulValue,
            recentText,
            materialsText: recentTextForTarget + outingSuffix,
            runId,
            runDate,
            controller,
            nowMs,
            prompts,
          }))
        }

        if (weeklyPlanned && wideFailed) {
          for (const target of ['self', 'user']) {
            if (!selected(target)) {
              skippedForSelection(target, prompts.specs[target].path)
              continue
            }
            addStage({
              stage: target,
              target: prompts.specs[target].path,
              status: 'skipped',
              decision: null,
              artifact: null,
              sourceIds: [],
              error: null,
              usage: null,
              reason: 'wide-collect-failed',
            })
          }
          if (!targeted) {
            markWeeklyResult(state, { anchor: weeklyState.anchor, success: false })
          }
        } else if (weeklyPlanned) {
          const selfMaterials = selectTaskMaterials(config, 'review.self', poolFor('review.self', profiles.self), { runDate })
          const userMaterials = selectTaskMaterials(config, 'review.user', poolFor('review.user', profiles.user), { runDate })
          let selfStage
          if (!selected('self')) {
            selfStage = skippedForSelection('self', prompts.specs.self.path)
          } else if (selfMaterials.length === 0) {
            selfStage = addStage({
              stage: 'self',
              target: prompts.specs.self.path,
              status: 'skipped',
              decision: null,
              artifact: null,
              sourceIds: [],
              error: null,
              usage: null,
              reason: 'no-materials',
            })
          } else {
            selfStage = await updateTarget({
              config, llm: this.llm,
              spec: prompts.specs.self,
              materials: selfMaterials,
              soulValue,
              recentText,
              materialsText: formatMaterialsForPrompt(selfMaterials),
              runId,
              runDate,
              controller,
              nowMs,
              prompts,
            })
            addStage(selfStage)
          }
          let userStage
          if (!selected('user')) {
            userStage = skippedForSelection('user', prompts.specs.user.path)
          } else if (userMaterials.length === 0) {
            userStage = addStage({
              stage: 'user',
              target: prompts.specs.user.path,
              status: 'skipped',
              decision: null,
              artifact: null,
              sourceIds: [],
              error: null,
              usage: null,
              reason: 'no-materials',
            })
          } else {
            userStage = await updateTarget({
              config, llm: this.llm,
              spec: prompts.specs.user,
              materials: userMaterials,
              soulValue,
              recentText,
              materialsText: formatMaterialsForPrompt(userMaterials),
              runId,
              runDate,
              controller,
              nowMs,
              prompts,
            })
            addStage(userStage)
          }
          if (!targeted) {
            const weeklyOk = selfStage.status !== 'failed' && userStage.status !== 'failed'
            markWeeklyResult(state, { anchor: weeklyState.anchor, success: weeklyOk })
          }
        }

      }
    } catch (error) {
      addStage({
        stage: 'engine', target: null, status: 'failed', decision: null,
        artifact: null, sourceIds: [], error: describe(error), usage: null,
      })
    } finally {
      try { this.llm.flushUsage?.() } catch { /* usage retry is best effort */ }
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
          this.warn(`素材使用记录写入失败：${describe(error)}`)
        }
      }
      // 手动选择目标只写本次运行记录，不改 lastSuccessDate / attemptsToday /
      // weekly，也不推进会话游标；否则会把当天的完整回顾或周更吞掉。
      if (!targeted && success && collection) {
        try {
          writeSessionCursors(config, collection.cursors)
        } catch (error) {
          this.warn(`会话游标写入失败：${describe(error)}`)
        }
      }
      try {
        if (targeted) {
          state.lastRun = {
            runId,
            runDate,
            status: run.status,
            startedAt,
            finishedAt,
            kind: 'manual-targets',
            targets,
          }
          state.currentRun = null
          writeMaintenanceState(config, state)
        } else {
          finishRun(config, state, { runId, runDate, status: run.status, success, nowMs: this.now() })
          writeMaintenanceState(config, state)
          if (state.consecutiveFailures === 3) {
            addNote(config, `回顾已经连续失败 ${state.consecutiveFailures} 次，请检查模型与网络。`)
          }
        }
      } catch (error) {
        this.warn(`维护状态写入失败：${describe(error)}`)
      }
      releaseMaintenanceLock(config, runId)
      if (triggerSessionId) {
        try {
          appendCompletion(config, {
            sessionId: triggerSessionId,
            runId,
            runDate,
            status: run.status,
            success,
            finishedAt,
          })
        } catch (error) {
          this.warn(`维护完成记录写入失败：${describe(error)}`)
        }
      }
      this.controller = null
    }
    return { runId, runDate, targets: targeted ? targets : null, status: run.status, success: run.status === 'ok', stages: run.stages }
  }
}

function describe(cause) {
  return cause instanceof Error ? cause.message : String(cause ?? '未知错误')
}
