/**
 * 维护直调模型封装。
 *
 * 平台契约（P0 实测，见修复方案 §7 / F1 / F4）：
 * - 每次尝试都要重新 prepareCall；复用并改配置会报 INVALID_PREPARED_CALL；
 * - finish.kind 为 stop / max-tokens / aborted / error；max-tokens 与 aborted 都算失败；
 * - 启动期 NO_ADAPTER / MISSING_CREDENTIAL 是凭据连接竞态，需要短退避重试；
 * - usage 字段是 inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens；
 * - 一次调用不属于任何会话，不会产生 session。
 */

import { localDateText, zonedIso } from '../storage/index.js'
import { appendUsageRecord } from '../usage/ledger.js'

export const TRANSIENT_SETUP_CODES = ['NO_ADAPTER', 'MISSING_CREDENTIAL']
export const MAX_ATTEMPTS = 3

const DEFAULT_BACKOFF = {
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  jitterRatio: 0.1,
}

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0
}

/** 把平台 TokenUsage 映射成账本内部字段。 */
export function mapUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const mapped = {
    uncachedInput: number(usage.inputTokens),
    cacheRead: number(usage.cacheReadTokens),
    cacheWrite: number(usage.cacheWriteTokens),
    output: number(usage.outputTokens),
  }
  if (mapped.uncachedInput + mapped.cacheRead + mapped.cacheWrite + mapped.output <= 0) return null
  return mapped
}

/**
 * 轻量文本聚合器：只关心 text-delta / usage / finish。
 * 不依赖 @deepseek-ai/dsh-llm 的内部 BlockAssembler，插件保持独立可发布。
 */
export function createTextAssembler() {
  let text = ''
  let usage = null
  let finish = null
  let chunks = 0
  return {
    push(chunk) {
      chunks += 1
      if (!chunk || typeof chunk !== 'object') return
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
      else if (chunk.type === 'usage') usage = mapUsage(chunk.usage) ?? usage
      else if (chunk.type === 'finish') finish = chunk.reason ?? null
    },
    result() {
      return { text, usage, finish, chunks }
    },
  }
}

export function classifyFinish(finish) {
  const kind = typeof finish?.kind === 'string' ? finish.kind : 'unknown'
  if (kind === 'stop') return { ok: true, kind }
  return {
    ok: false,
    kind,
    code: kind === 'max-tokens' ? 'MAX_TOKENS' : (finish?.failure?.code ?? kind.toUpperCase()),
    message: finish?.failure?.message ?? `finish kind ${kind}`,
    retryAfterMs: finish?.failure?.providerRetryAfterMs,
  }
}

/** 去掉 markdown 围栏后再解析 JSON；失败时返回可读错误与截断内容。 */
export function parseJsonOutput(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return { ok: false, error: '输出为空', raw }
  const candidates = [raw]
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  if (fenced?.[1]) candidates.push(fenced[1].trim())
  const firstBrace = raw.indexOf('{')
  const lastBrace = raw.lastIndexOf('}')
  if (firstBrace !== -1 && lastBrace > firstBrace) candidates.push(raw.slice(firstBrace, lastBrace + 1))
  for (const candidate of candidates) {
    try {
      return { ok: true, value: JSON.parse(candidate), raw }
    } catch {
      /* try the next candidate */
    }
  }
  return { ok: false, error: '不是合法 JSON', preview: raw.slice(0, 200), raw }
}

const DECISIONS = new Set(['NO_UPDATE', 'DECAY_UPDATE', 'UPDATE'])

/** 校验判断输出；返回规范化后的 decision。 */
export function validateDecision(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'decision 必须是对象' }
  }
  const decision = String(value.decision ?? '').trim().toUpperCase()
  if (!DECISIONS.has(decision)) return { ok: false, error: `decision 不在枚举内：${value.decision}` }
  if (typeof value.reason !== 'string' || !value.reason.trim()) {
    return { ok: false, error: 'reason 必须是非空字符串' }
  }
  const asList = input => (Array.isArray(input) ? input.map(item => String(item)).filter(Boolean) : [])
  return {
    ok: true,
    decision,
    reason: value.reason.trim(),
    changes: asList(value.changes),
    decay: asList(value.decay),
  }
}

/** 情绪整合输出校验。 */
export function validateEmotion(value) {
  if (!value || typeof value !== 'object') return { ok: false, error: '输出必须是对象' }
  if (value.update !== true) return { ok: true, update: false }
  const label = typeof value.label === 'string' ? value.label.trim().slice(0, 20) : ''
  const clamp = input => Math.max(-1, Math.min(1, Number(input) || 0))
  const clamp01 = input => Math.max(0, Math.min(1, Number(input) || 0))
  return {
    ok: true,
    update: true,
    label: label || '有变化',
    valence: clamp(value.valence),
    energy: clamp01(value.energy),
    attention: clamp01(value.attention),
    reason: typeof value.reason === 'string' ? value.reason.trim() : '',
  }
}

/**
 * 校验写作输出：纯 Markdown 正文、长度上限、必要标题。
 * headings 为空表示自由结构（日记）。
 */
export function validateWriting(text, { cap, headings = [], forbid = [] } = {}) {
  let body = String(text ?? '').trim()
  if (!body) return { ok: false, error: '正文为空' }
  if (body.startsWith('```')) {
    const inner = /```(?:markdown|md)?\s*([\s\S]*?)```/i.exec(body)
    if (inner?.[1]) body = inner[1].trim()
  }
  // 去掉常见的解释性前后缀：模型偶尔会写“这是更新后的版本：”之类。
  body = body.replace(/^(以下是|这是|更新后)[^\n]*\n+/, '').trim()
  if (/作为(一个)?\s*AI/i.test(body)) return { ok: false, error: '正文出现 AI 自述' }
  for (const pattern of forbid) {
    if (pattern.test(body)) return { ok: false, error: `正文包含禁止内容：${pattern}` }
  }
  if (Number.isFinite(cap) && body.length > cap) {
    return { ok: false, error: `正文超过上限 ${cap} 字（实际 ${body.length} 字）`, length: body.length }
  }
  for (const heading of headings) {
    if (!body.includes(heading)) return { ok: false, error: `缺少标题：${heading}` }
  }
  return { ok: true, text: body, length: body.length }
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      return
    }
    const timer = setTimeout(resolve, Math.max(0, ms))
    signal?.addEventListener?.('abort', () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    }, { once: true })
  })
}

function isRetryableCode(code, retryPolicy) {
  if (!code) return false
  if (TRANSIENT_SETUP_CODES.includes(code)) return true
  const codes = retryPolicy?.retryableCodes ?? ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']
  return codes.includes(code)
}

function backoffMs(retryPolicy, attempt, retryAfterMs) {
  if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) return Math.min(retryAfterMs, 60_000)
  const policy = { ...DEFAULT_BACKOFF, ...(retryPolicy ?? {}) }
  const base = Math.min(policy.initialDelayMs * (2 ** (attempt - 1)), policy.maxDelayMs)
  const jitter = 1 + (Math.random() * 2 - 1) * policy.jitterRatio
  return Math.round(base * jitter)
}

function timeoutError() {
  const error = new Error('维护调用超时')
  error.name = 'TimeoutError'
  error.code = 'TIMEOUT'
  return error
}

export class MaintenanceLlm {
  constructor({ ctx, config, logger } = {}) {
    this.ctx = ctx
    this.config = config
    this.logger = logger
    this.selection = null
    this.usageQueue = []
  }

  /** 当前默认模型；服务缺失时返回 null，维护整体跳过。 */
  available() {
    try {
      const selection = this.ctx?.get?.('agentDefaultModel')?.currentSelection?.()
      if (selection && typeof selection.provider === 'string' && typeof selection.model === 'string') {
        this.selection = selection
        return selection
      }
    } catch {
      /* 服务缺失按不可用处理 */
    }
    return null
  }

  useSelection(selection) {
    if (selection) this.selection = selection
  }

  recordUsage({ runId, stage, attempt, model, tokens }) {
    if (!tokens) return null
    const dateText = localDateText(this.config)
    this.usageQueue.push({
      sessionId: 'maintenance',
      turn: runId,
      callId: `${runId}:${stage}:${attempt}`,
      category: 'maintenance',
      model,
      tokens,
      ts: zonedIso(this.config),
      dateText,
    })
    return this.flushUsage()
  }

  /** 维护调用没有 turn/end；失败记录留在队列里，下一次调用或 run 结束时重试。 */
  flushUsage() {
    let last = null
    for (let index = 0; index < this.usageQueue.length;) {
      try {
        last = appendUsageRecord(this.config, this.usageQueue[index])
        this.usageQueue.splice(index, 1)
      } catch (error) {
        this.logger?.warn?.(`[dsh-ta] usage 记录失败，保留待重试：${error?.message ?? error}`)
        index += 1
      }
    }
    return last
  }

  /**
   * 执行一次维护调用（含重试）。
   * 返回 { ok, text, usage, finishKind, code, message, attempts, callIds }，不抛错。
   */
  async call({
    runId, stage, system, input, maxTokens = 1000, timeoutMs = 60_000,
    reasoningEffort, signal, purpose = 'ta-maintenance', attemptLimit = MAX_ATTEMPTS,
  } = {}) {
    this.flushUsage()
    const llm = this.ctx?.get?.('llm')
    const selection = this.selection ?? this.available()
    if (!llm || typeof llm.prepareCall !== 'function') {
      return { ok: false, code: 'LLM_UNAVAILABLE', message: 'llm 服务不可用', attempts: 0, callIds: [] }
    }
    if (!selection) {
      return { ok: false, code: 'MODEL_UNAVAILABLE', message: '没有可用的默认模型', attempts: 0, callIds: [] }
    }
    const effort = reasoningEffort ?? this.config?.maintenanceReasoningEffort ?? 'low'
    const callIds = []
    let totalUsage = null
    let lastFailure = null
    let retryPolicy = null

    for (let attempt = 1; attempt <= Math.max(1, attemptLimit); attempt += 1) {
      if (signal?.aborted) {
        return { ok: false, code: 'ABORTED', message: '运行已取消', attempts: attempt - 1, callIds, usage: totalUsage }
      }
      const callId = `${runId ?? 'run'}:${stage ?? 'stage'}:${attempt}`
      callIds.push(callId)
      const controller = new AbortController()
      let timedOut = false
      const onAbort = () => controller.abort()
      signal?.addEventListener?.('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        timedOut = true
        controller.abort(timeoutError())
      }, Math.max(1, timeoutMs))
      let usage = null
      let finish = null
      let text = ''
      let thrown = null
      try {
        const prepared = await llm.prepareCall({
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: effort,
          maxTokens,
        }, controller.signal)
        retryPolicy = prepared.retryPolicy ?? retryPolicy
        const assembler = createTextAssembler()
        for await (const chunk of prepared.stream({
          ...prepared.config,
          system,
          messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
          purpose,
          signal: controller.signal,
        })) {
          assembler.push(chunk)
        }
        const result = assembler.result()
        text = result.text
        usage = result.usage
        finish = result.finish
      } catch (error) {
        thrown = error
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener?.('abort', onAbort)
      }

      if (usage) {
        totalUsage = {
          uncachedInput: (totalUsage?.uncachedInput ?? 0) + usage.uncachedInput,
          cacheRead: (totalUsage?.cacheRead ?? 0) + usage.cacheRead,
          cacheWrite: (totalUsage?.cacheWrite ?? 0) + usage.cacheWrite,
          output: (totalUsage?.output ?? 0) + usage.output,
        }
        this.recordUsage({ runId, stage, attempt, model: selection.model, tokens: usage })
      }

      if (thrown) {
        const abortedByUser = signal?.aborted === true
        const code = abortedByUser
          ? 'ABORTED'
          : (timedOut ? 'TIMEOUT' : (thrown?.code ?? (controller.signal.aborted ? 'TIMEOUT' : 'UNKNOWN')))
        lastFailure = {
          code: abortedByUser ? 'ABORTED' : code,
          message: String(thrown?.message ?? thrown),
        }
        if (abortedByUser) {
          return { ok: false, ...lastFailure, attempts: attempt, callIds, usage: totalUsage, finishKind: 'aborted' }
        }
        if (isRetryableCode(code, retryPolicy) && attempt < attemptLimit) {
          try {
            await delay(backoffMs(retryPolicy, attempt), signal)
          } catch {
            return { ok: false, code: 'ABORTED', message: '运行已取消', attempts: attempt, callIds, usage: totalUsage }
          }
          continue
        }
        return { ok: false, ...lastFailure, attempts: attempt, callIds, usage: totalUsage, finishKind: 'error' }
      }

      const classified = classifyFinish(finish)
      if (classified.ok) {
        return {
          ok: true,
          text,
          usage: totalUsage,
          finishKind: classified.kind,
          attempts: attempt,
          callIds,
        }
      }
      const abortedByUser = signal?.aborted === true
      const normalizedCode = classified.kind === 'aborted' && !abortedByUser && timedOut
        ? 'TIMEOUT'
        : (classified.kind === 'aborted' ? 'ABORTED' : classified.code)
      lastFailure = { code: normalizedCode, message: classified.message }
      if (normalizedCode === 'ABORTED') {
        return { ok: false, ...lastFailure, attempts: attempt, callIds, usage: totalUsage, finishKind: classified.kind }
      }
      if (classified.code === 'MAX_TOKENS') {
        // 预算不够不是网络问题：重试同一提示词只会再被截断，交给上层处理（保留旧文件）。
        return { ok: false, ...lastFailure, attempts: attempt, callIds, usage: totalUsage, finishKind: classified.kind }
      }
      if (isRetryableCode(normalizedCode, retryPolicy) && attempt < attemptLimit) {
        try {
          await delay(backoffMs(retryPolicy, attempt, classified.retryAfterMs), signal)
        } catch {
          return { ok: false, code: 'ABORTED', message: '运行已取消', attempts: attempt, callIds, usage: totalUsage }
        }
        continue
      }
      return { ok: false, ...lastFailure, attempts: attempt, callIds, usage: totalUsage, finishKind: classified.kind }
    }
    return { ok: false, code: lastFailure?.code ?? 'UNKNOWN', message: lastFailure?.message ?? '未知失败', attempts: attemptLimit, callIds, usage: totalUsage }
  }
}
