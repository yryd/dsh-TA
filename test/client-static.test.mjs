/**
 * 静态审计 src/client/client.js（0.4 四件套设置页，单文件）。
 *
 * 没有浏览器控制时，只做源码层断言：单文件约束与 10 个分区顺序、请求契约、
 * 生命周期超时、SOUL 单字段编辑、称呼 / 建议 / 维护轮询、主题 token，
 * 以及已删除的旧 USER.md 迁移、周更、旧 Host 兼容与 ta-review 残留。
 * 这不是渲染验收，也不能替代真实视觉检查。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'src', 'client', 'client.js'), 'utf8')

function indexOfOrFail(needle) {
  const index = source.indexOf(needle)
  assert.notEqual(index, -1, `client.js 缺少：${needle}`)
  return index
}

function block(name, startPattern, endPattern) {
  const start = source.search(startPattern)
  assert.notEqual(start, -1, `缺少 ${name} 声明`)
  const end = source.indexOf(endPattern, start)
  assert.notEqual(end, -1, `缺少 ${name} 结尾：${endPattern}`)
  return source.slice(start, end)
}

test('单文件约束：只加载 exports["./client"]，只 require react', () => {
  assert.match(source, /window\.__ModuleLoader__\.load\(\{/)
  assert.match(source, /factory\(require\) \{/)
  assert.match(source, /require\('react'\)/)
  // 客户端插件只加载一个资源：不允许再 import / require 任何其它文件。
  assert.equal([...source.matchAll(/\brequire\(/g)].length, 1, '除 react 外不得 require 其它模块')
  assert.equal(/^\s*import\s/m.test(source), false, 'client.js 不应含 ESM import')
  assert.equal(/\bimport\s*\(/.test(source), false, 'client.js 不应含动态 import()')
  assert.equal(/\bexport\s+(?:default|const|let|var|function|class|\{)/.test(source), false, 'client.js 不应含 export')
  assert.equal(/require\(['"][^'"]*\.(?:js|mjs|cjs)['"]\)/.test(source), false, '不得 require 其它文件')
  assert.equal(source.includes('@deepseek-ai'), false, '不得出现 @deepseek-ai 包引用')
})

test('文件顶部分区目录与 10 个 section banner 顺序一致', () => {
  const sections = [
    [1, '常量与默认值'],
    [2, '样式'],
    [3, 'API 基础'],
    [4, '通用 hooks'],
    [5, '通用组件'],
    [6, '配置页'],
    [7, '人设页'],
    [8, '状态页'],
    [9, '高级页'],
    [10, '插件入口 / 注册'],
  ]
  let previous = -1
  for (const [number, title] of sections) {
    const index = indexOfOrFail(`// ===== ${number}. ${title} =====`)
    assert.ok(index > previous, `分区顺序错误：${number}. ${title}`)
    previous = index
  }

  // 顶部目录注释必须列出全部分区。
  const header = source.slice(0, indexOfOrFail('window.__ModuleLoader__.load'))
  for (const [, title] of sections) {
    assert.ok(header.includes(title), `模块头目录缺少分区：${title}`)
  }
  assert.match(header, /单文件/)

  // 插件入口固定收尾：inject 声明依赖，apply 负责注册。
  const entry = indexOfOrFail('    return {\n      inject:')
  assert.ok(entry > indexOfOrFail('// ===== 10. 插件入口 / 注册 ====='), '插件入口应位于文件末尾')
  assert.match(source.slice(entry), /\n      inject: \['slots', 'conversation', 'uiWorkspace', 'workspaces', 'configForms'\],\n      apply,\n/)
})

test('四个页签与配置页信息架构', () => {
  const tabs = ['配置', '人设', '状态', '高级']
  let previous = -1
  for (const label of tabs) {
    const index = indexOfOrFail(`label: '${label}'`)
    assert.ok(index > previous, `页签顺序错误：${label}`)
    previous = index
  }

  // 配置页只做配置：家置顶 → ReMe/IM 两列；全局状态和回顾在状态页。
  const order = ['h(HomeCard', 'h(RemeCard', 'h(ImCard']
  previous = -1
  for (const needle of order) {
    const index = indexOfOrFail(needle)
    assert.ok(index > previous, `配置页顺序错误：${needle}`)
    previous = index
  }

  for (const needle of ['h(PersonaPage', 'h(StatusPage', 'h(AdvancedPage']) {
    indexOfOrFail(needle)
  }
  assert.match(source, /h\(Panel, \{ id: 'ta-panel-config'/)
  assert.match(source, /h\(Panel, \{ id: 'ta-panel-persona'/)
  assert.match(source, /h\(Panel, \{ id: 'ta-panel-status'/)
  assert.match(source, /h\(Panel, \{ id: 'ta-panel-advanced'/)
  assert.equal(source.includes('CompletionCard'), false)
  assert.equal(source.includes('h(ReadyStrip'), false)
  assert.equal(source.includes('完成设置'), false)
  assert.match(source, /h\(ReviewCard, \{/)
  assert.match(source, /h\(SoulProposalsCard, \{/)

  // 状态页花销卡在状态信息之前。
  const usage = indexOfOrFail('h(UsageCard, null)')
  const hero = indexOfOrFail("className: 'ta-status-hero'")
  assert.ok(usage < hero, '状态页花销卡应排在状态信息之前')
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

  const defaultsMatch = source.match(/const ADVANCED_DEFAULTS = \{([\s\S]*?)\n    \}/)
  assert.ok(defaultsMatch, '缺少 ADVANCED_DEFAULTS 声明')
  assert.equal(defaultsMatch[1].includes('taHome'), false, 'ADVANCED_DEFAULTS 不能包含 taHome')

  // taHome 只允许作为读取已配置家的只读提示，不能作为提交字段/路径出现。
  assert.equal(/path:\s*\[\s*['"]taHome['"]\s*\]/.test(source), false, '配置写入不能提交 taHome')
  assert.equal(source.includes('taHome:'), false, 'client.js 不得给 taHome 赋值')
  assert.equal(/\[['"]taHome['"]\]/.test(source), false, 'client.js 不得把 taHome 作为写入字段')
})

test('人设页只剩 SOUL 单字段编辑器，保存带 revision 且 409 提示刷新', () => {
  assert.match(source, /h\(SoulEditor, \{/)
  assert.match(source, /body: \{ field: 'soul', content: submittedContent, revision: submittedRevision \}/)
  assert.match(source, /saved\.revision/)
  assert.match(source, /cause\.status === 409/)
  assert.match(source, /PERSONA_CONFLICT/)
  assert.match(source, /文件已被其他会话修改/)
  assert.match(source, /field: 'soul'/)

  // 0.3 的 USER 编辑器与统一保存按钮已移除；旧 USER.md 迁移卡也一并删除。
  assert.equal(source.includes("field: 'user'"), false, '人设页不能再提交 field:user')
  assert.equal(source.includes('PersonaFieldCard'), false, '不能再保留双字段 PersonaFieldCard')
  assert.equal(source.includes('保存人设'), false)
  assert.equal(source.includes('soulRevision: baseline.soulRevision'), false)
  assert.equal(source.includes('MigrationCard'), false, '迁移卡已删除')
  assert.equal(source.includes('/migration/user'), false, '/migration/user 资源已删除')

  // 硬上限 5000；超预算只警告，允许保存。
  assert.match(source, /const PERSONA_MAX_CHARS = 5000/)
  assert.match(source, /超出预算/)
  assert.match(source, /仍可保存/)
})

test('称呼走 /settings/address 读写，空字符串表示不注入', () => {
  assert.match(source, /useResource\('\/settings\/address'/)
  assert.match(source, /call\('\/settings\/address', \{\s*\n\s*method: 'PUT',\s*\n\s*body: \{ addressAs: value \}/)
  assert.match(source, /const ADDRESS_MAX_CHARS = 40/)
  assert.match(source, /function trimAddress\(/)
  assert.match(source, /空字符串表示不注入/)
  assert.match(source, /单行，最多 40 字/)
  assert.match(source, /称呼已保存/)
})

test('SOUL 建议只读：不提供接受/拒绝，只可清空', () => {
  assert.match(source, /function SoulProposalsCard\(/)
  assert.match(source, /soul-proposals\/clear/)
  assert.match(source, /清空建议/)
  assert.match(source, /不会写 SOUL/)
  assert.match(source, /ta_soul_propose/)
  assert.equal(source.includes('/soul-proposals/${encodeURIComponent'), false)
  assert.equal(source.includes('revision: soulRevision'), false)
  assert.equal(source.includes('onAccepted'), false)
  assert.equal(source.includes('onRejected'), false)
})

test('回顾：高级页 POST /maintenance/run，轮询 /runs/latest，支持按目标运行', () => {
  assert.match(source, /body = selected\.length > 0 \? \{ targets: selected \} : \{\}/)
  assert.match(source, /call\('\/runs\/latest'\)/)
  assert.match(source, /const MAINTENANCE_POLL_INTERVAL_MS = 2000/)
  assert.match(source, /setInterval\(async \(\) =>/)
  assert.match(source, /state\.running/)
  assert.match(source, /maintenance\.running/)
  assert.match(source, /'立即回顾'/)
  assert.match(source, /'回顾中…'/)
  assert.match(source, /自定义范围/)
  assert.match(source, /REVIEW_SCOPE_OPTIONS/)
  assert.match(source, /'更新选中项'/)
  assert.equal(source.includes('forceProfile'), false)
})

test('回顾轮询随组件卸载停止，普通请求仍保留 8s 超时与取消', () => {
  assert.match(source, /if \(!tracking \|\| !alive\.current\) return undefined/)
  assert.match(source, /cancelled = true/)
  assert.match(source, /clearInterval\(timer\)/)
  assert.match(source, /const REQUEST_TIMEOUT_MS = 8000/)
  assert.match(source, /const timer = setTimeout\(/)
  assert.match(source, /controller\.abort\(\)/)
  assert.match(source, /controllers\.current\.add\(controller\)/)
})

test('状态页四件套只读 status.core，不再回退 status.persona 或旧 Host 文案', () => {
  for (const needle of ['SOUL.md', 'self/ME.md', 'RECENT-MEMORY.md', '认识/USER.md']) {
    indexOfOrFail(needle)
  }
  assert.match(source, /const coreCards = \[/)
  assert.match(source, /core\.self/)
  assert.match(source, /core\.recent/)
  assert.match(source, /core\.user/)
  assert.match(source, /const soulInfo = core\.soul \|\| null/)
  assert.match(source, /record\.chars/)
  assert.match(source, /record\.cap/)
  assert.match(source, /record\.truncated/)
  assert.match(source, /status\.core && typeof status\.core === 'object'/)

  // 只认 0.4 的 status.core，不再回退 status.persona / 旧版 Host。
  assert.equal(source.includes('status.persona'), false, '不得再回退 status.persona')
  assert.equal(source.includes('persona.soulBudget'), false, '不得再回退 persona.soulBudget')
  assert.equal(source.includes('旧版 Host 没有返回'), false, '旧 Host 降级文案已删除')
  assert.equal(source.includes('Host 端可能还是旧版本'), false, '旧 Host 版本提示已删除')
  assert.equal(source.includes('暂时无法读取这个文件的状态'), true, '缺失时应显示中性的“暂时无法读取”')
})

test('状态页回顾卡：状态统计与立即回顾合并在同一张卡', () => {
  assert.match(source, /function ReviewCard\(/)
  assert.equal(source.includes('function ReviewStatusCard'), false)
  assert.match(source, /title: '回顾'/)
  assert.match(source, /maintenance\.lastSuccessDate/)
  assert.match(source, /maintenance\.lastAttemptAt/)
  assert.match(source, /maintenance\.nextRetryAt/)
  assert.match(source, /maintenance\.consecutiveFailures/)
  assert.match(source, /maintenance\.lastRun/)
  assert.match(source, /maintenanceRunLabel/)
  assert.match(source, /上次运行/)
  assert.match(source, /下次重试/)
  assert.match(source, /连续失败/)
  assert.match(source, /maintenance\.weekly/)
  assert.match(source, /className: 'ta-action-block'/)
  assert.match(source, /'立即回顾'/)
  assert.equal(source.includes("'立即运行维护'"), false, '旧文案已删除')
  assert.equal(source.includes("'立即整理人物与自我'"), false, '旧双按钮已删除')
})

test('高级页回顾设置：字段、默认值与入口', () => {
  const fields = block('ADVANCED_FIELDS', /const ADVANCED_FIELDS = \[/, '\n    ]')
  for (const name of [
    'maintenanceEnabled', 'maintenanceTime', 'maintenanceReasoningEffort',
    'maintenanceMaxAttempts', 'maintenanceRetryMinutes', 'addressAs', 'imOwnerOnly',
    'jurisdictions', 'timezone',
  ]) {
    assert.match(fields, new RegExp(`'${name}'`), `ADVANCED_FIELDS 缺少 ${name}`)
  }
  assert.equal(fields.includes('weekly'), false, 'ADVANCED_FIELDS 不得再有周更字段')

  const defaults = block('ADVANCED_DEFAULTS', /const ADVANCED_DEFAULTS = \{/, '\n    }')
  assert.match(defaults, /maintenanceEnabled: true/)
  assert.match(defaults, /maintenanceTime: '23:00'/)
  assert.match(defaults, /maintenanceReasoningEffort: 'low'/)
  assert.match(defaults, /remeEndpoint: ''/)
  assert.match(defaults, /jurisdictions: \[\]/)
  assert.match(defaults, /timezone: ''/)
  assert.equal(defaults.includes('weekly'), false, 'ADVANCED_DEFAULTS 不得再有周更字段')

  assert.match(source, /const MAINTENANCE_CONFIG_FIELDS = \[/)
  assert.match(source, /h\(ReviewSettingsCard, \{/)
  assert.equal(source.includes('h\(MaintenanceSettingsCard'), false, '配置页不再放维护卡')
  assert.match(source, /'立即回顾'/)
  assert.match(source, /REVIEW_SCOPE_OPTIONS/)
  assert.equal(source.includes("'立即整理人物与自我'"), false)
  assert.match(source, /const CONFIG_FIELDS = \['remeEndpoint', \.\.\.ADVANCED_FIELDS\]/)
  for (const effort of ['off', 'low', 'high', 'max']) {
    assert.match(source, new RegExp(`value: '${effort}'`), `缺少推理强度选项 ${effort}`)
  }
  assert.equal(source.includes('weeklyDay'), false, 'weeklyDay 已删除')
  assert.equal(source.includes('weeklyUpdateEnabled'), false, 'weeklyUpdateEnabled 已删除')
  assert.equal(source.includes('reviewScheduleEnabled'), false, 'reviewScheduleEnabled 已退役')
})

test('高级页回顾提示词：默认折叠、只读契约、保存/恢复/历史与冲突提示', () => {
  assert.match(source, /function ReviewPromptsCard\(/)
  assert.match(source, /h\(ReviewPromptsCard, \{/)
  assert.match(source, /title: '回顾提示词'/)
  assert.match(source, /call\('\/prompts\/review'\)/)
  assert.match(source, /\/prompts\/review\/\$\{encodeURIComponent\(current\.id\)\}/)
  assert.match(source, /const \[expanded, setExpanded\] = React\.useState\(false\)/)
  assert.match(source, /'aria-expanded': expanded/)
  assert.match(source, /只读契约（不可编辑）/)
  assert.match(source, /历史版本/)
  assert.match(source, /载入草稿/)
  assert.match(source, /下一次回顾生效/)
  assert.match(source, /previewTemplate/)
  assert.match(source, /放弃修改并切换/)
  assert.match(source, /已被其他会话修改/)
  assert.match(source, /先创建 TA 的家，才能保存回顾提示词/)
  assert.match(source, /重启 DSH 后再打开这里/)
  assert.match(source, /未保存修改/)
})

test('IM 卡显示绑定/模式并可切换 imOwnerOnly；仍不写 IM Connect 配置', () => {
  assert.match(source, /function ImCard\(/)
  assert.match(source, /imOwnerOnly/)
  assert.match(source, /describeImMode/)
  assert.match(source, /dmBindings/)
  assert.match(source, /mode === 'reduced'/)
  assert.match(source, /reduced/)
  assert.match(source, /owner/)
  assert.match(source, /IM 只注入人格/)
  assert.match(source, /不会修改 IM Connect 的配置/)
  assert.equal(/channels\.json/.test(source), false)
  assert.equal(/sessions\.json/.test(source), false)
  assert.equal(/imConnectDir/.test(source), false)
  assert.equal(/\/api\/dsh-ta\/(?:im|integrations)[^\n]*method:\s*'POST'/i.test(source), false)
})

test('转生必须输入“转生”确认，删除旧家需要额外确认', () => {
  assert.match(source, /reincarnateWord\.trim\(\) === '转生'/)
  assert.match(source, /deleteWord\.trim\(\) === '删除旧家'/)
  assert.match(source, /confirm: '转生'/)
  assert.match(source, /body\.deleteConfirm = '删除旧家'/)
  assert.match(source, /deleteOldHome, setDeleteOldHome\] = React\.useState\(false\)/)
  assert.match(source, /disabled:\s*!canSubmit/)
  assert.match(source, /h\(ReincarnatePanel, \{/)
  assert.equal(source.includes('/lifecycle/destroy'), false)
  assert.equal(source.includes('清空记忆'), false)
  assert.equal(source.includes('销毁'), false)
})

test('ReMe 区明确标注长期记忆，并提示由用户自行重置', () => {
  assert.match(source, /长期记忆 · ReMe/)
  assert.match(source, /ReMe 是独立的长期记忆服务/)
  assert.match(source, /设置页不提供清空按钮，也不会删除 ReMe 数据/)
  assert.match(source, /停止 ReMe 服务 → 备份或删除 workspace → 重启 ReMe/)
  assert.match(source, /ReMe 地址/)
})

test('高级页保留现有配置项，不再暴露回顾任务或周更', () => {
  assert.match(source, /h\(AdvancedPage, \{/)
  for (const needle of ['对话捕获', '夜间任务', '主动消息', '可查看的目录', '时区', '表情频率']) {
    indexOfOrFail(needle)
  }
  assert.match(source, /const ADVANCED_FIELDS = \[/)
  assert.match(source, /saveAdvanced/)
  assert.match(source, /恢复默认值/)
  assert.equal(source.includes('reviewScheduleEnabled'), false)
  assert.equal(source.includes('回顾日程'), false)
  assert.match(source, /h\(ReviewSettingsCard, \{/)
  assert.match(source, /h\(SoulProposalsCard, \{/)
  assert.equal(source.includes('回顾任务'), false)
  assert.equal(source.includes('weeklyUpdateEnabled'), false)
})

test('注册 settings.section 与图标槽位，ID/order/label 与契约一致', () => {
  assert.match(source, /ctx\.slots\.inject\('settings\.section'/)
  assert.match(source, /name: 'settings\.section',\s*\n\s*id: 'dsh-ta',\s*\n\s*order: 30,\s*\n\s*label: \(\) => 'TA 的家'/)
  assert.match(source, /ctx\.slots\.inject\('settings\.section\.icon'/)
  assert.match(source, /ctx\.slots\.inject\('sidebar\.footer\.action'/)
  assert.match(source, /ctx\.slots\.inject\('tool\.call\.toolview'/)
})

test('花销卡提供受控的本地清零按钮', () => {
  assert.match(source, /\/api\/dsh-ta\/usage\/reset/)
  assert.match(source, /confirm: '清零'/)
  assert.match(source, /只删除本地花销记录/)
  assert.match(source, /确认清零/)
  assert.match(source, /state\/usage\/\*\.jsonl/)
})

test('路径锁使用内联 SVG 锁，不再使用 emoji', () => {
  assert.match(source, /function LockIcon\(/)
  assert.match(source, /h\(LockIcon, \{ size: 14 \}\)/)
  assert.match(source, /h\(LockIcon, \{ size: 12 \}\)/)
  assert.equal(source.includes('🔒'), false)
})

test('设置导航图标是 16 网格描边房子 + 实心小星，不靠 opacity 区分选中', () => {
  const icon = source.slice(indexOfOrFail('function TaIcon('), indexOfOrFail('function TaSettings('))
  assert.match(icon, /viewBox: '0 0 16 16'/)
  assert.match(icon, /fill: 'none'/)
  assert.match(icon, /stroke: 'currentColor'/)
  assert.match(icon, /strokeWidth: 1\.3/)
  assert.match(icon, /vectorEffect: 'non-scaling-stroke'/)
  assert.match(icon, /fill: 'currentColor'/)
  assert.equal(icon.includes('opacity'), false)
})

test('旧 USER.md 迁移 / 周更 / 旧 Host 兼容 / ta-review 已彻底删除', () => {
  const banned = [
    '迁移', 'MigrationCard', 'legacyUser', 'migrationPaused', 'migration.warnings',
    'status.migration', '/migration/user', '待确认迁移',
    'weeklyDay', 'weeklyUpdateEnabled', 'weekdayLabel', 'WEEKDAY_LABELS', '周更',
    'status.persona', '旧版 Host', '旧版本', '旧 Host', 'Host 端', '升级并重启',
    'reviewScheduleEnabled', 'reviewSchedule', 'ta-review', 'ta_review',
  ]
  for (const needle of banned) {
    assert.equal(source.includes(needle), false, `client.js 不应再出现：${needle}`)
  }
})

test('设置页使用主题 token 而非硬编码颜色', () => {
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, '不应出现硬编码十六进制颜色')
  assert.equal(/\b(?:rgb|hsl)a?\(/.test(source), false, '不应出现 rgb()/hsl() 颜色')
  assert.match(source, /var\(--dsw-alias-/)
})

test('去找Ta 使用 /status 展开后的绝对 home，不把 ~ 注册成 Workspace', () => {
  assert.match(source, /status\.home/)
  assert.match(source, /home = status\.home/)
  assert.match(source, /工作区路径尚未展开/)
  assert.match(source, /workspaces\.create\(\{ path: value \}\)/)
})

test('0.5 默认值不再指向个人路径，SOUL 建议只可清空', () => {
  assert.equal(source.includes('~/TATA/home'), false, '不得再有 TATA 默认路径')
  assert.equal(source.includes('DEFAULT_HOME_PATH'), false, 'DEFAULT_HOME_PATH 已移除')
  assert.match(source, /const EXAMPLE_HOME_PATH = '~\/TA'/)
  assert.match(source, /remeEndpoint: ''/)
  assert.match(source, /jurisdictions: \[\]/)
  assert.match(source, /timezone: ''/)
  assert.match(source, /soul-proposals\/clear/)
  assert.match(source, /清空建议/)
})

test('状态页回顾卡合并状态和操作，高级页只留回顾设置', () => {
  assert.match(source, /function ReviewCard\(/)
  assert.equal(source.includes('function ReviewNowCard'), false)
  assert.match(source, /h\(ReviewCard, \{/)
  assert.match(source, /h\(ReviewSettingsCard, \{/)
  assert.match(source, /h\(SoulProposalsCard, \{/)
  assert.match(source, /title: '回顾'/)
  assert.match(source, /title: '回顾设置'/)
  assert.equal(source.includes("h('hr', { className: 'ta-divider' })"), false)
  assert.match(source, /className: 'ta-check-title'[^\n]*item\.label/)
  assert.match(source, /className: 'ta-check-hint'[^\n]*item\.hint/)
  assert.match(source, /不会算作当天完整回顾完成/)
})

test('状态页连接卡把 ReMe 和 IM 分成两条独立连接', () => {
  assert.match(source, /长期记忆 ReMe/)
  assert.match(source, /IM Connect/)
  assert.match(source, /describeImConnectionShort/)
  assert.match(source, /账号已配置/)
  assert.match(source, /className: 'ta-connect-block'/)
})

test('SOUL 编辑器默认折叠，空内容展开，便于长文本页面滑动', () => {
  assert.match(source, /className: 'ta-fold-head ta-soul-fold'/)
  assert.match(source, /'aria-expanded': expanded/)
  assert.match(source, /展开编辑/)
  assert.match(source, /autoExpandedRef/)
  assert.match(source, /!String\(data\.soul \?\? ''\)\.trim\(\)/)
  assert.match(source, /className: 'ta-textarea ta-textarea--tall'/)
})

test('人设页表达章节迁移：只预览并追加到草稿，不自动改写 SOUL', () => {
  assert.match(source, /data\.expression/)
  assert.match(source, /missingExpression/)
  assert.match(source, /补充到草稿/)
  assert.match(source, /不会自动改写/)
  assert.match(source, /已追加到草稿/)
  assert.match(source, /missingExpression\.map/)
})
