/**
 * 静态审计 client.js（0.3.0 设置页）。
 *
 * 没有浏览器控制时，只做源码层断言：区块顺序、生命周期请求超时、taHome 不进
 * 高级表单、不 import DSH Client 包、IM 只读、确认文案。
 * 这不是渲染验收，也不能替代真实视觉检查；渲染相关结论见验收报告的限制说明。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

function indexOfOrFail(needle) {
  const index = source.indexOf(needle)
  assert.notEqual(index, -1, `client.js 缺少：${needle}`)
  return index
}

test('主区块顺序：TA 状态 → TA 的家 → TA 是谁 → 关于你 → 连接 → TA 写的东西 → 完成设置', () => {
  const sections = [
    "title: 'TA 状态'",
    "title: 'TA 的家'",
    "title: 'TA 是谁'",
    "title: '关于你'",
    "title: '连接'",
    "title: 'TA 写的东西'",
    "title: '完成设置'",
  ]
  let previous = -1
  for (const section of sections) {
    const index = indexOfOrFail(section)
    assert.ok(index > previous, `区块顺序错误：${section} 应排在前一个区块之后`)
    previous = index
  }

  // 渲染顺序同样是强约束；花销卡与高级配置允许出现在完成设置之前。
  const renders = [
    'h(StatusCard',
    'h(HomeSection',
    'h(PersonaEditor',
    'h(Connections',
    'h(GeneratedSection',
    'h(CompletionSection',
  ]
  previous = -1
  for (const render of renders) {
    const index = indexOfOrFail(render)
    assert.ok(index > previous, `渲染顺序错误：${render} 应排在前一个区块之后`)
    previous = index
  }
})

test('生命周期请求都显式带超时：init 30s、转生 120s，且不再有销毁', () => {
  const expectations = [
    ["call('/home/init'", /timeoutMs:\s*30000/],
    ["call('/lifecycle/reincarnate'", /timeoutMs:\s*120000/],
  ]
  for (const [needle, pattern] of expectations) {
    const index = indexOfOrFail(needle)
    assert.match(source.slice(index, index + 700), pattern, `${needle} 缺少预期的 timeoutMs`)
  }

  const lifecycleCalls = [...source.matchAll(/call\('\/lifecycle\/[a-z-]+'/g)].length
  const lifecycleCallsWithTimeout = [...source.matchAll(/call\('\/lifecycle\/[a-z-]+',\s*\{[\s\S]{0,400}?timeoutMs:/g)].length
  assert.equal(lifecycleCalls, 1)
  assert.equal(lifecycleCallsWithTimeout, 1, '生命周期请求必须带 timeoutMs')
  assert.equal(source.includes('/lifecycle/destroy'), false, '销毁路由不应再出现在 client.js')
})

test('普通设置不显示、不提交 taHome；ADVANCED_FIELDS 明确排除它', () => {
  const fieldsMatch = source.match(/const ADVANCED_FIELDS = \[([\s\S]*?)\]/)
  assert.ok(fieldsMatch, '缺少 ADVANCED_FIELDS 声明')
  assert.equal(fieldsMatch[1].includes('taHome'), false, 'ADVANCED_FIELDS 不能包含 taHome')

  const defaultsMatch = source.match(/const ADVANCED_DEFAULTS = \{([\s\S]*?)\n\s{4}\}/)
  assert.ok(defaultsMatch, '缺少 ADVANCED_DEFAULTS 声明')
  assert.equal(defaultsMatch[1].includes('taHome'), false, 'ADVANCED_DEFAULTS 不能包含 taHome')

  // taHome 只允许作为读取已配置家的只读提示，不能作为提交字段/路径出现。
  assert.equal(/path:\s*\[\s*['"]taHome['"]\s*\]/.test(source), false, '配置写入不能提交 taHome')
  assert.equal(source.includes('taHome:'), false, 'client.js 不得给 taHome 赋值')
  assert.equal(/\[['"]taHome['"]\]/.test(source), false, 'client.js 不得把 taHome 作为写入字段')
})

test('不 import 任何 DSH Client 包，React 只来自模块表', () => {
  assert.equal(/@deepseek-ai/.test(source), false, 'client.js 不得出现 @deepseek-ai 包引用')
  assert.equal(/^\s*import\s/m.test(source), false, 'client.js 不应含 ESM import，React 由模块表提供')
  assert.match(source, /require\('react'\)/)
  assert.match(source, /window\.__ModuleLoader__\.load\(\{/)
})

test('人设冲突文案与 revision 提交契约', () => {
  assert.match(source, /文件已被其他会话修改/)
  assert.match(source, /soulRevision:\s*baseline\.soulRevision/)
  assert.match(source, /userRevision:\s*baseline\.userRevision/)
  assert.match(source, /cause\.status === 409|code === 'PERSONA_CONFLICT'/)
})

test('转生必须输入“转生”确认，删除旧家需要额外确认', () => {
  assert.match(source, /reincarnateWord\.trim\(\) === '转生'/)
  assert.match(source, /deleteWord\.trim\(\) === '删除旧家'/)
  assert.match(source, /confirm: '转生'/)
  assert.match(source, /deleteConfirm = '删除旧家'/)
  assert.match(source, /deleteOldHome, setDeleteOldHome\] = React\.useState\(false\)/)
  assert.match(source, /disabled:\s*!reincarnateReady/)
  assert.equal(source.includes('/lifecycle/destroy'), false)
  assert.equal(source.includes('清空记忆'), false)
  assert.equal(source.includes('销毁'), false)
})

test('ReMe 区明确标注长期记忆，并提示由用户自行重置', () => {
  assert.match(source, /ReMe · 长期记忆/)
  assert.match(source, /这是长期记忆/)
  assert.match(source, /设置页不会删除 ReMe 数据/)
  assert.match(source, /停止服务、备份或删除 workspace 后重启/)
  assert.match(source, /ReMe 地址（长期记忆）/)
})

test('IM 只做只读检测，不写 im-connect 配置', () => {
  assert.match(source, /不会修改 IM Connect 的配置/)
  assert.equal(/channels\.json/.test(source), false)
  assert.equal(/sessions\.json/.test(source), false)
  assert.equal(/imConnectDir/.test(source), false)
  assert.equal(/\/api\/dsh-ta\/(?:im|integrations)[^\n]*method:\s*'POST'/i.test(source), false)
})

test('注册 settings.section 与图标槽位，ID/order/label 与契约一致', () => {
  assert.match(source, /ctx\.slots\.inject\('settings\.section'/)
  assert.match(source, /name: 'settings\.section',\s*\n\s*id: 'dsh-ta',\s*\n\s*order: 30,\s*\n\s*label: \(\) => 'TA 的家'/)
  assert.match(source, /ctx\.slots\.inject\('settings\.section\.icon'/)
})

test('设置页使用主题 token 而非硬编码颜色', () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, '不应出现硬编码十六进制颜色')
  assert.equal(/\b(?:rgb|hsl)a?\(/.test(source), false, '不应出现 rgb()/hsl() 颜色')
  assert.match(source, /var\(--dsw-alias-/)
})
