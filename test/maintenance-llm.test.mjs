import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/host/config.js'
import {
  classifyFinish, MaintenanceLlm, mapUsage, parseJsonOutput, validateDecision, validateEmotion,
  validateWriting,
} from '../src/host/maintenance/llm.js'

function home() {
  return mkdtempSync(join(tmpdir(), 'dsh-ta-llm-'))
}

const RETRY_POLICY = {
  mode: 'normal',
  maxRetries: 5,
  retryableCodes: ['EMPTY_RESPONSE', 'INVALID_TOOL_ARGUMENTS', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'],
  initialDelayMs: 1,
  maxDelayMs: 5,
  jitterRatio: 0,
}

function streamOf(script, signal) {
  async function* generate() {
    if (script.kind === 'hang') {
      await new Promise(resolve => {
        if (signal?.aborted) return resolve()
        signal?.addEventListener?.('abort', resolve, { once: true })
      })
      yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'aborted' } } }
      return
    }
    if (script.kind === 'throw') {
      const error = new Error(script.message ?? 'boom')
      error.code = script.code
      throw error
    }
    if (script.kind === 'error') {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: script.code, message: script.message ?? script.code } } }
      return
    }
    if (script.kind === 'max-tokens') {
      yield { type: 'text-delta', index: 0, text: '半截' }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 4 } }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: script.text.slice(0, 3) }
    yield { type: 'text-delta', index: 0, text: script.text.slice(3) }
    yield { type: 'usage', usage: { inputTokens: 100, cacheReadTokens: 20, outputTokens: 30 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  return generate()
}

function mockContext(scripts) {
  const prepared = []
  let index = 0
  return {
    prepared,
    ctx: {
      get(name) {
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) }
        if (name === 'llm') {
          return {
            async prepareCall(config) {
              const script = scripts[index] ?? { kind: 'text', text: '默认' }
              prepared.push(config)
              index += 1
              if (script.kind === 'throw' && script.at === 'prepare') {
                const error = new Error(script.message ?? 'no adapter')
                error.code = script.code
                throw error
              }
              return {
                config: { ...config },
                adapterDefaults: {},
                retryPolicy: RETRY_POLICY,
                stream: options => streamOf(script, options.signal),
              }
            },
          }
        }
        return undefined
      },
    },
  }
}

function fixture(scripts) {
  const dir = home()
  const config = normalizeConfig({ taHome: dir, maintenanceReasoningEffort: 'off' })
  const { ctx, prepared } = mockContext(scripts)
  return { dir, config, ctx, prepared, llm: new MaintenanceLlm({ ctx, config }) }
}

function usageRecords(dir) {
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  try {
    return readFileSync(join(dir, 'state/usage', `${date}.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  } catch {
    return []
  }
}

test('一次成功调用返回正文与 usage，并按 callId 记账', async () => {
  const { dir, llm } = fixture([{ kind: 'text', text: '{"decision":"NO_UPDATE"}' }])
  const result = await llm.call({
    runId: 'run-1', stage: 'recent', system: '只输出 JSON', input: '素材', maxTokens: 200,
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, '{"decision":"NO_UPDATE"}')
  assert.deepEqual(result.usage, { uncachedInput: 100, cacheRead: 20, cacheWrite: 0, output: 30 })
  assert.equal(result.attempts, 1)
  const records = usageRecords(dir)
  assert.equal(records.length, 1)
  assert.equal(records[0].callId, 'run-1:recent:1')
  assert.equal(records[0].category, 'maintenance')
  assert.equal(records[0].sessionId, 'maintenance')
  assert.deepEqual(records[0].tokens, { uncachedInput: 100, cacheRead: 20, cacheWrite: 0, output: 30 })
})

test('启动期 NO_ADAPTER 会重新 prepareCall 并重试成功', async () => {
  const { dir, ctx, prepared, config } = fixture([
    { kind: 'throw', at: 'prepare', code: 'NO_ADAPTER' },
    { kind: 'text', text: 'ok' },
  ])
  const llm = new MaintenanceLlm({ ctx, config })
  const result = await llm.call({ runId: 'run-2', stage: 'emotion', system: 's', input: 'i' })
  assert.equal(result.ok, true)
  assert.equal(result.attempts, 2)
  assert.equal(prepared.length, 2)
  assert.deepEqual(result.callIds, ['run-2:emotion:1', 'run-2:emotion:2'])
  const records = usageRecords(dir)
  assert.equal(records.length, 1)
  assert.equal(records[0].callId, 'run-2:emotion:2')
})

test('RATE_LIMIT 按 retryPolicy 退避重试，最多三次', async () => {
  const { llm, prepared } = fixture([
    { kind: 'error', code: 'RATE_LIMIT' },
    { kind: 'error', code: 'RATE_LIMIT' },
    { kind: 'text', text: 'ok' },
  ])
  const result = await llm.call({ runId: 'run-3', stage: 'diary', system: 's', input: 'i' })
  assert.equal(result.ok, true)
  assert.equal(result.attempts, 3)
  assert.equal(prepared.length, 3)
})

test('max-tokens 当失败且不重试', async () => {
  const { llm } = fixture([{ kind: 'max-tokens' }, { kind: 'text', text: '不该走到这里' }])
  const result = await llm.call({ runId: 'run-4', stage: 'diary', system: 's', input: 'i' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'MAX_TOKENS')
  assert.equal(result.attempts, 1)
  assert.equal(result.finishKind, 'max-tokens')
})

test('没有默认模型时直接跳过', async () => {
  const { config } = fixture([])
  const llm = new MaintenanceLlm({ ctx: { get: () => undefined }, config })
  const result = await llm.call({ runId: 'r', stage: 's', system: 's', input: 'i' })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'LLM_UNAVAILABLE')
})

test('外层取消时不重试', async () => {
  const { llm, prepared } = fixture([{ kind: 'text', text: 'never' }])
  const controller = new AbortController()
  controller.abort()
  const result = await llm.call({ runId: 'run-5', stage: 's', system: 's', input: 'i', signal: controller.signal })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'ABORTED')
  assert.equal(prepared.length, 0)
})

test('超时按 TIMEOUT 重试，最终失败', async () => {
  const { llm, prepared } = fixture([
    { kind: 'hang' }, { kind: 'hang' }, { kind: 'hang' },
  ])
  const result = await llm.call({
    runId: 'run-6', stage: 'writing', system: 's', input: 'i', timeoutMs: 20,
  })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'TIMEOUT')
  assert.equal(result.attempts, 3)
  assert.equal(prepared.length, 3)
})

test('每次尝试都重新 prepareCall，且显式传 reasoningEffort', async () => {
  const { llm, prepared } = fixture([{ kind: 'text', text: 'ok' }])
  await llm.call({ runId: 'run-7', stage: 's', system: 's', input: 'i', maxTokens: 123 })
  assert.equal(prepared[0].reasoningEffort, 'off')
  assert.equal(prepared[0].maxTokens, 123)
  assert.equal(prepared[0].provider, 'deepseek-official')
})

test('mapUsage 把平台字段映射成账本字段', () => {
  assert.deepEqual(mapUsage({ inputTokens: 5, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 1 }), {
    uncachedInput: 5, cacheRead: 3, cacheWrite: 1, output: 2,
  })
  assert.equal(mapUsage({}), null)
})

test('classifyFinish 区分 stop 与失败原因', () => {
  assert.equal(classifyFinish({ kind: 'stop' }).ok, true)
  assert.equal(classifyFinish({ kind: 'max-tokens' }).code, 'MAX_TOKENS')
  assert.equal(classifyFinish({ kind: 'error', failure: { code: 'SERVER' } }).code, 'SERVER')
  assert.equal(classifyFinish({ kind: 'aborted', failure: { code: 'ABORTED' } }).ok, false)
})

test('JSON 解析兼容围栏与前后说明', () => {
  assert.equal(parseJsonOutput('```json\n{"decision":"UPDATE"}\n```').ok, true)
  assert.equal(parseJsonOutput('好的：{"decision":"UPDATE"} 以上').ok, true)
  assert.equal(parseJsonOutput('not json').ok, false)
  assert.equal(parseJsonOutput('').ok, false)
})

test('判断输出校验 decision 枚举与 reason', () => {
  assert.equal(validateDecision({ decision: 'UPDATE', reason: '有变化' }).ok, true)
  assert.equal(validateDecision({ decision: 'update', reason: '大小写兼容' }).decision, 'UPDATE')
  assert.equal(validateDecision({ decision: 'MAYBE', reason: 'x' }).ok, false)
  assert.equal(validateDecision({ decision: 'UPDATE', reason: '   ' }).ok, false)
  assert.deepEqual(validateDecision({ decision: 'UPDATE', reason: 'x', changes: ['a'] }).changes, ['a'])
})

test('情绪输出校验与 clamp', () => {
  assert.deepEqual(validateEmotion({ update: false }), { ok: true, update: false })
  const updated = validateEmotion({ update: true, label: '平静', valence: 2, energy: -1, attention: 0.5 })
  assert.equal(updated.valence, 1)
  assert.equal(updated.energy, 0)
  assert.equal(updated.attention, 0.5)
})

test('写作输出校验：长度、标题、AI 自述与围栏', () => {
  assert.equal(validateWriting('# 最近记着的事\n- 一件小事', { cap: 100, headings: ['## 还热着'] }).ok, false)
  const fenced = validateWriting('```markdown\n# 最近记着的事\n## 还热着\n- 小事\n```', {
    cap: 100, headings: ['# 最近记着的事', '## 还热着'],
  })
  assert.equal(fenced.ok, true)
  assert.match(fenced.text, /^# 最近记着的事/)
  assert.equal(validateWriting('作为 AI 我不能', { cap: 100 }).ok, false)
  assert.equal(validateWriting('正文'.repeat(60), { cap: 100 }).ok, false)
  assert.equal(validateWriting('', { cap: 100 }).ok, false)
})
