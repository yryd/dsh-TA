/**
 * 出门 · 探索 设置卡的源码级审计。
 *
 * client.js 是单文件宿主插件，没有浏览器时只能做静态断言：卡片入口、
 * 配置字段、运行时 API 路径、隐藏候选不落文本、禁用原因与折叠默认值。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'src', 'client', 'client.js'), 'utf8')

const HERE_DOC = [
  '常量与默认值',
  '样式',
  'API 基础',
  '通用 hooks',
  '通用组件',
  '配置页',
  '人设页',
  '状态页',
  '高级页',
  '插件入口 / 注册',
]

function block(name, startPattern, endPattern) {
  const start = source.search(startPattern)
  assert.notEqual(start, -1, `缺少 ${name} 声明`)
  const end = source.indexOf(endPattern, start)
  assert.notEqual(end, -1, `缺少 ${name} 结尾：${endPattern}`)
  return source.slice(start, end)
}

function outingCard() {
  return block('OutingCard', /function OutingCard\(/, '\n      function AdvancedPage(')
}

test('出门卡不破坏单文件客户端约束与 10 个分区顺序', () => {
  assert.match(source, /window\.__ModuleLoader__\.load\(\{/)
  assert.match(source, /factory\(require\) \{/)
  assert.equal([...source.matchAll(/\brequire\(/g)].length, 1, '除 react 外不得 require 其它模块')
  assert.equal(/^\s*import\s/m.test(source), false, 'client.js 不应含 ESM import')
  assert.equal(/\bimport\s*\(/.test(source), false, 'client.js 不应含动态 import()')
  assert.equal(/\bexport\s+(?:default|const|let|var|function|class|\{)/.test(source), false, 'client.js 不应含 export')
  assert.equal(source.includes('@deepseek-ai'), false, '不得出现 @deepseek-ai 包引用')

  let previous = -1
  for (const [index, title] of HERE_DOC.entries()) {
    const at = source.indexOf(`// ===== ${index + 1}. ${title} =====`)
    assert.notEqual(at, -1, `缺少分区：${index + 1}. ${title}`)
    assert.ok(at > previous, `分区顺序错误：${index + 1}. ${title}`)
    previous = at
  }
})

test('高级页有独立的「出门 · 探索」卡片，默认折叠且不占用夜间任务卡', () => {
  const card = outingCard()
  assert.match(card, /title: '出门 · 探索'/)
  assert.match(card, /const \[expanded, setExpanded\] = React\.useState\(false\)/)
  assert.match(card, /'aria-expanded': expanded/)
  assert.match(card, /expanded \? h\('div', \{ className: 'ta-fold-body' \}, body\(\)\) : null/)
  assert.match(source, /h\(OutingCard, \{/)

  const advanced = block('AdvancedPage', /function AdvancedPage\(/, '\n      // ===== 10. 插件入口 / 注册')
  assert.match(advanced, /02:00 清理旧出门记录/)
  assert.match(advanced, /22:45 可查看目录记录/)
  assert.match(advanced, /task.id === 'outing' \? h\(OutingCard/)
})

test('配置字段加入 ADVANCED_DEFAULTS / ADVANCED_FIELDS / CONFIG_FIELDS', () => {
  const outingFields = [
    'outingEnabled',
    'outingWindowStart',
    'outingWindowEnd',
    'outingDeepenWeight',
    'outingRandomSource',
    'outingTrendSources',
    'outingSuggestEnabled',
    'outingSearchProvider',
    'outingMaxPerDay',
    'outingStaleMinutes',
    'outingMaxChars',
    'outingBudgetEnabled',
    'outingBudgetPerDayCny',
    'outingBudgetPerTripCny',
    'outingUnpricedTokenCap',
    'outingCustomUrl',
    'outingCustomJsonPath',
    'outingCustomHeader',
    'outingCustomTimeoutMs',
  ]

  const fields = block('ADVANCED_FIELDS', /const ADVANCED_FIELDS = \[/, '\n    ]')
  for (const name of outingFields) {
    assert.match(fields, new RegExp(`'${name}'`), `ADVANCED_FIELDS 缺少 ${name}`)
  }

  const defaults = block('ADVANCED_DEFAULTS', /const ADVANCED_DEFAULTS = \{/, '\n    }')
  assert.match(defaults, /outingEnabled: true/)
  assert.match(defaults, /outingWindowStart: '09:00'/)
  assert.match(defaults, /outingWindowEnd: '21:30'/)
  assert.match(defaults, /outingDeepenWeight: 60/)
  assert.match(defaults, /outingRandomSource: 'hybrid'/)
  assert.match(defaults, /outingTrendSources: \['bilibili', 'moegirl'\]/)
  assert.match(defaults, /outingBudgetEnabled: true/)
  assert.match(defaults, /outingBudgetPerDayCny: 1/)
  assert.match(defaults, /outingBudgetPerTripCny: 0\.3/)
  assert.match(defaults, /outingUnpricedTokenCap: 200000/)
  assert.match(defaults, /outingCustomTimeoutMs: 8000/)

  assert.match(source, /const CONFIG_FIELDS = \['remeEndpoint', \.\.\.ADVANCED_FIELDS\]/)
  assert.match(source, /successMessage: '已保存。出门相关设置从下一次出门开始生效。'/)
})

test('卡片包含开关、时间窗、权重、随机来源、当下层、自定义 API 与金额字段', () => {
  const card = outingCard()
  assert.match(card, /config\.update\('outingEnabled'/)
  assert.match(card, /textField\('outingWindowStart'/)
  assert.match(card, /textField\('outingWindowEnd'/)
  assert.match(card, /numberField\('outingDeepenWeight', 0, 100\)/)
  assert.match(card, /config\.update\('outingRandomSource'/)
  assert.match(card, /config\.update\('outingTrendSources'/)
  assert.match(card, /textField\('outingCustomUrl'/)
  assert.match(card, /textField\('outingCustomJsonPath'/)
  assert.match(card, /textField\('outingCustomHeader'/)
  assert.match(card, /numberField\('outingCustomTimeoutMs', 1000, 60000\)/)
  assert.match(card, /config\.update\('outingBudgetEnabled'/)
  assert.match(card, /numberField\('outingBudgetPerDayCny', 0\)/)
  assert.match(card, /numberField\('outingBudgetPerTripCny', 0\)/)
  assert.match(card, /numberField\('outingUnpricedTokenCap', 1000\)/)

  for (const value of ['hybrid', 'corpus', 'trend', 'custom']) {
    assert.match(source, new RegExp(`value: '${value}'`), `随机来源缺少 ${value}`)
  }
  for (const id of ['bilibili', 'moegirl', 'zhihu']) {
    assert.match(source, new RegExp(`id: '${id}'`), `当下层缺少 ${id}`)
  }
})

test('当下层复选框正确增删数组，模式权重显示探索 = 100 - 深入', () => {
  const card = outingCard()
  assert.match(card, /\[\.\.\.trendSources\.filter\(id => id !== option\.id\), option\.id\]/)
  assert.match(card, /trendSources\.filter\(id => id !== option\.id\)/)
  assert.match(card, /100 - deepenValue/)
  assert.match(card, /深入 \$\{Math\.round\(deepenValue\)\}% \/ 探索 \$\{Math\.round\(exploreValue\)\}%/)
})

test('下一次出门关键词 / 随机 / 清除 / 现在出门调用约定路径', () => {
  const card = outingCard()
  assert.match(card, /下一次出门关键词/)
  assert.match(card, /只对下一次出门生效/)
  assert.match(card, /keywordDirtyRef/)
  assert.match(card, /useResource\('\/outing'/)
  assert.match(card, /call\('\/outing\/next', \{ method: 'PUT', body: \{ keyword: value \} \}\)/)
  assert.match(card, /call\('\/outing\/random', \{ method: 'POST', body: \{\}, timeoutMs: 30000 \}\)/)
  assert.match(card, /call\('\/outing\/random', \{ method: 'DELETE' \}\)/)
  assert.match(card, /call\('\/outing\/next', \{ method: 'PUT', body: \{ keyword: '' \} \}\)/)
  assert.match(card, /call\('\/outing\/run', \{/)
  assert.match(card, /timeoutMs: 30000/)
  assert.match(card, /await reloadOuting\(\)/)

  // 保存关键词后把输入同步为规范化结果；随机后清空输入。
  assert.match(card, /setKeyword\(value\)/)
  assert.match(card, /setKeyword\(''\)/)
})

test('随机只显示隐藏候选数量，绝不渲染候选文本', () => {
  const card = outingCard()
  assert.match(source, /已随机（隐藏）/)
  assert.match(source, /hiddenSeedCount/)
  assert.equal(source.includes('hiddenSeeds'), false, 'client.js 不得引用 hiddenSeeds 文本/字段')
  assert.equal(source.includes('candidates'), false, 'client.js 不得引用 candidates 候选文本')
  assert.match(card, /const count = Number\(result && result\.count\)/)
  assert.match(card, /个候选，.*可反复重抽/)
})

test('接口不可用时显示接口不可用，不误报未初始化', () => {
  assert.match(source, /const apiUnavailable = outingState\.phase === 'unavailable'/)
  assert.match(source, /出门接口不可用；需要重载 dsh-ta Host 插件/)
  assert.match(source, /apiUnavailable \? '接口不可用' : \(initialized \? '已初始化' : '未初始化'\)/)
})

test('现在出门按未初始化 / active / 次数 / 预算禁用并给出原因', () => {
  assert.match(source, /function outingRunBlockedReason\(outing\)/)
  assert.match(source, /先创建 TA 的家，才能出门/)
  assert.match(source, /已有出门进行中/)
  assert.match(source, /今天的出门次数已用完/)
  assert.match(source, /今天的出门金额额度已用完/)
  assert.match(source, /budget\.enabled && Number\.isFinite\(remaining\) && remaining <= 0/)
  assert.match(source, /disabled: saving \|\| !initialized \|\| busyNow \|\| Boolean\(blocker\)/)
  assert.match(source, /sessionId\.slice\(0, 8\)/)
})

test('时间 / 金额 / 状态文案是纯函数，金额币种跟随 budget.currency', () => {
  assert.match(source, /function formatOutingTime\(value\)/)
  assert.match(source, /function formatOutingMoney\(value, currency\)/)
  assert.match(source, /currency: code/)
  assert.match(source, /minimumFractionDigits: 2/)
  assert.match(source, /const currency = budget\.currency \|\| 'CNY'/)
  assert.match(source, /formatOutingMoney\(budget\.spentToday, currency\)/)
  assert.match(source, /formatOutingMoney\(budget\.perDay, currency\)/)
  assert.match(source, /formatOutingMoney\(budget\.remainingToday, currency\)/)
  assert.match(source, /formatOutingMoney\(activeBudget\.spentCny, currency\)/)
  assert.match(source, /formatOutingMoney\(activeBudget\.limitCny, currency\)/)

  assert.match(source, /function outingPlanStatusLabel\(status\)/)
  for (const status of ['planned', 'running', 'done', 'skipped', 'failed', 'budget-exceeded']) {
    assert.match(source, new RegExp(`(?:'${status}'|${status}):`), `缺少状态文案 ${status}`)
  }
  assert.match(source, /本次因金额上限中止/)
  assert.match(source, /function describeOutingPlan\(plan\)/)
  assert.match(source, /function describeOutingToday\(outing\)/)
})

test('自定义 API 折叠区与金额上限说明不缺失', () => {
  const card = outingCard()
  assert.match(card, /const \[customOpen, setCustomOpen\] = React\.useState\(false\)/)
  assert.match(card, /'aria-controls': 'ta-outing-custom'/)
  assert.match(card, /id: 'ta-outing-custom'/)
  assert.match(card, /计入自由出门 \+ 22:45 辖区 \+ 聊天里的出门 turn；回顾\/心跳不计/)
  assert.match(card, /未定价/)
})

test('错误显示服务端 message，且请求复用 call 的超时与卸载 abort', () => {
  const card = outingCard()
  assert.match(card, /setActionError\(errorMessage\(cause\)\)/)
  assert.match(card, /outingState\.phase === 'unavailable'/)
  assert.match(card, /cause && cause\.cancelled/)
  assert.match(source, /function useApi\(\)/)
  assert.match(source, /const controller = new AbortController\(\)/)
  assert.match(source, /controller\.abort\(\)/)
})

test('出门提示词卡片：列表、编辑、契约、预览、历史与恢复默认', () => {
  assert.match(source, /function OutingPromptsCard/)
  assert.match(source, /title: '出门提示词'/)
  assert.match(source, /call\('\/prompts\/outing'\)/)
  assert.match(source, /call\(`\/prompts\/outing\/\$\{encodeURIComponent\(current\.id\)\}`/)
  assert.match(source, /只读契约（不可编辑）/)
  assert.match(source, /预览拼装结果/)
  assert.match(source, /历史版本/)
  assert.match(source, /恢复默认/)
  assert.match(source, /previewTemplate/)
  assert.match(source, /h\(OutingPromptsCard, \{/)
  assert.match(source, /下一次出门生效/)
})

test('提示词卡片的未保存状态上报高级页，切换标签会确认', () => {
  assert.match(source, /ReviewPromptsCard\(\{ call, alive, homeReady, onDirtyChange \}\)/)
  assert.match(source, /OutingPromptsCard\(\{ call, alive, homeReady, onDirtyChange \}\)/)
  assert.match(source, /onDirtyChange\?\.\(dirty\)/)
  assert.match(source, /advancedConfigDirty \|\| reviewPromptsDirty \|\| outingPromptsDirty/)
  assert.match(source, /onReviewPromptsDirty: setReviewPromptsDirty/)
  assert.match(source, /onOutingPromptsDirty: setOutingPromptsDirty/)
  assert.match(source, /高级页有未保存修改，切换后不会保留/)
})

test('任务视图包含 5 任务、渐进加载、素材编辑与两种预览', () => {
  assert.match(source, /function TaskCenterCard/)
  assert.match(source, /call\('\/tasks'/)
  assert.match(source, /call\(`\/tasks\/\$\{encodeURIComponent\(id\)\}`/)
  assert.match(source, /call\(`\/tasks\/\$\{encodeURIComponent\(openId\)\}\/preview`/)
  assert.match(source, /样例拼装/)
  assert.match(source, /当前数据拼装/)
  assert.match(source, /素材选择/)
  assert.match(source, /保存素材方案/)
  assert.match(source, /恢复默认/)
  assert.match(source, /判断→写作/)
  assert.match(source, /id: 'task-review-prompts'/)
  assert.match(source, /id: 'task-outing-prompts'/)
  assert.match(source, /onTaskCenterDirty: setTaskCenterDirty/)
  assert.match(source, /detailRef/)
  assert.match(source, /previewRef/)
})

test('任务卡配方：5 张卡、块选择/锁定/排序、保存/预览与原文入口', () => {
  assert.match(source, /function TaskRecipeCard/)
  assert.match(source, /const RECIPE_TASKS = \[/)
  assert.match(source, /id: 'chat', title: '日常会话'/)
  assert.match(source, /id: 'review', title: '回顾'/)
  assert.match(source, /id: 'diary', title: '日记'/)
  assert.match(source, /id: 'workspace', title: '工作区调研'/)
  assert.match(source, /id: 'outing', title: '外出'/)
  assert.match(source, /tasks\/\$\{encodeURIComponent\(taskId\)\}\/composition/)
  assert.match(source, /disabled: block\.locked/)
  assert.match(source, /保存配方/)
  assert.match(source, /恢复默认配方/)
  assert.match(source, /调度与高级设置/)
  assert.match(source, /ta-raw-prompts/)
  assert.match(source, /样例预览/)
  assert.match(source, /当前数据预览/)
  assert.match(source, /ta-task-block\$\{block\.locked \? ' is-locked' : ''\}/)
})
