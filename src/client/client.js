/**
 * dsh-ta 设置页 client 半边（单文件，对应 package.json exports["./client"]）。
 *
 * 顶部 SegmentedTabs 分四个页签：
 *   配置（默认）→ 人设 → 状态 → 高级
 *
 * 信息架构：
 *   - 配置：折叠的“TA 的家”、长期记忆（ReMe）与 IM 检测两列卡片，
 *     服务就绪条置底。
 *   - 人设：SOUL 单编辑器、称呼、SOUL 建议队列。
 *   - 状态：人格文件、回顾记录、连接、日记与花销卡；花销可二次确认清零。
 *   - 高级：回顾、SOUL 建议、对话捕获、夜间任务、出门 · 探索、可查看的目录、时区、表情频率。
 *
 * 文件分区（自上而下，也是建议的阅读/改动顺序）：
 *   1. 常量与默认值（含纯函数：格式化 / 校验 / 文案）
 *   2. 样式
 *   3. API 基础
 *   4. 通用 hooks
 *   5. 通用组件
 *   6. 配置页
 *   7. 人设页
 *   8. 状态页
 *   9. 高级页
 *   10. 插件入口 / 注册
 *
 * 约束：
 * - 单文件：DSH 客户端插件只加载 exports["./client"] 这一个资源，
 *   所以这里不得 import / require 任何其它文件，全部实现保持在本文件内。
 * - 只使用 --dsw-alias-* 主题 token，不写死颜色；全部样式 scoped 在 .ta- 前缀。
 * - React 由宿主模块表提供，不 import 任何 Client 包，不用 JSX。
 * - 普通设置不显示、不提交家路径；家路径只由初始化 / 转生写入。
 * - 所有请求都带 AbortController 与超时，组件卸载时终止。
 */
window.__ModuleLoader__.load({
  id: 'dsh-ta',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    // ===== 1. 常量与默认值 =====

    const API_ROOT = '/api/dsh-ta'
    const EXAMPLE_HOME_PATH = '~/TA'
    const REQUEST_TIMEOUT_MS = 8000
    const PERSONA_MAX_CHARS = 5000
    const DEFAULT_PERSONA_BUDGETS = { soul: 2500 }
    const ADDRESS_MAX_CHARS = 40
    const MAINTENANCE_POLL_INTERVAL_MS = 2000
    const MAINTENANCE_POLL_LIMIT_MS = 90000

    const MAINTENANCE_EFFORTS = [
      { value: 'off', label: 'off（关闭推理）' },
      { value: 'low', label: 'low（低）' },
      { value: 'high', label: 'high（高）' },
      { value: 'max', label: 'max（最高）' },
    ]

    const REVIEW_SCOPE_OPTIONS = [
      { value: 'diary', label: '日记', hint: '写当天日记；已有当天日记会跳过。' },
      { value: 'recent', label: '最近记着的事', hint: '更新 RECENT-MEMORY.md。' },
      { value: 'self', label: '对自己的理解', hint: '更新 self/ME.md，使用最近 7 天素材。' },
      { value: 'user', label: '对对方的认识', hint: '更新 认识/USER.md，使用最近 7 天素材。' },
      { value: 'emotion', label: '情绪', hint: '当天有情绪评价时整合。' },
    ]

    const OUTING_RANDOM_SOURCE_OPTIONS = [
      { value: 'hybrid', label: '混合（词库 + 当下）' },
      { value: 'corpus', label: '词库' },
      { value: 'trend', label: '当下' },
      { value: 'custom', label: '自定义' },
    ]

    const OUTING_TREND_SOURCE_OPTIONS = [
      { id: 'bilibili', label: 'B 站热门' },
      { id: 'moegirl', label: '萌娘百科' },
      { id: 'zhihu', label: '知乎热榜' },
    ]

    const OUTING_PLAN_STATUS_LABELS = {
      planned: '已计划',
      running: '进行中',
      done: '已出门',
      skipped: '已跳过',
      failed: '失败',
      'budget-exceeded': '本次因金额上限中止',
    }

    const OUTING_MODE_LABELS = { deepen: '深入', explore: '探索' }

    const OUTING_SOURCE_LABELS = {
      given: '关键词',
      random: '随机',
      jurisdiction: '辖区',
      memory: '记忆',
    }

    // 高级页回顾卡可写字段；addressAs 走专用 /settings/address 接口。
    const MAINTENANCE_CONFIG_FIELDS = [
      'maintenanceEnabled',
      'maintenanceTime',
      'maintenanceReasoningEffort',
      'maintenanceMaxAttempts',
      'maintenanceRetryMinutes',
    ]

    const ADVANCED_DEFAULTS = {
      remeEndpoint: '',
      jurisdictions: [],
      captureEnabled: true,
      captureInterval: 5,
      heartbeatEnabled: false,
      heartbeatActiveStart: '08:00',
      heartbeatActiveEnd: '23:00',
      dreamEnabled: true,
      outingCleanupEnabled: true,
      jurisdictionOutingEnabled: true,
      jurisdictionOutingTime: '22:45',
      outingEnabled: true,
      outingWindowStart: '09:00',
      outingWindowEnd: '21:30',
      outingDeepenWeight: 60,
      outingRandomSource: 'hybrid',
      outingTrendSources: ['bilibili', 'moegirl'],
      outingSuggestEnabled: false,
      outingSearchProvider: 'web',
      outingMaxPerDay: 4,
      outingStaleMinutes: 20,
      outingMaxChars: 6000,
      outingBudgetEnabled: true,
      outingBudgetPerDayCny: 1,
      outingBudgetPerTripCny: 0.3,
      outingUnpricedTokenCap: 200000,
      outingCustomUrl: '',
      outingCustomJsonPath: '',
      outingCustomHeader: '',
      outingCustomTimeoutMs: 8000,
      timezone: '',
      stickerMinGapMinutes: 30,
      stickerMaxPerDay: 12,
      maintenanceEnabled: true,
      maintenanceTime: '23:00',
      maintenanceReasoningEffort: 'low',
      maintenanceMaxAttempts: 2,
      maintenanceRetryMinutes: 30,
      addressAs: '',
      imOwnerOnly: true,
    }

    // 高级页可提交字段：明确排除家路径；长期记忆地址在“配置”页的卡片里保存。
    const ADVANCED_FIELDS = [
      'jurisdictions',
      'captureEnabled',
      'captureInterval',
      'heartbeatEnabled',
      'heartbeatActiveStart',
      'heartbeatActiveEnd',
      'dreamEnabled',
      'outingCleanupEnabled',
      'jurisdictionOutingEnabled',
      'jurisdictionOutingTime',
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
      'timezone',
      'stickerMinGapMinutes',
      'stickerMaxPerDay',
      'maintenanceEnabled',
      'maintenanceTime',
      'maintenanceReasoningEffort',
      'maintenanceMaxAttempts',
      'maintenanceRetryMinutes',
      'addressAs',
      'imOwnerOnly',
    ]

    // 读取配置时需要的全部字段（含 ReMe 地址）；ReMe 地址不出现于高级页。
    const CONFIG_FIELDS = ['remeEndpoint', ...ADVANCED_FIELDS]

    const TAB_ITEMS = [
      { value: 'config', label: '配置', id: 'ta-tab-config', panelId: 'ta-panel-config' },
      { value: 'persona', label: '人设', id: 'ta-tab-persona', panelId: 'ta-panel-persona' },
      { value: 'status', label: '状态', id: 'ta-tab-status', panelId: 'ta-panel-status' },
      { value: 'advanced', label: '高级', id: 'ta-tab-advanced', panelId: 'ta-panel-advanced' },
    ]

    // --- 纯函数（格式化 / 校验 / 文案） ---

    function parseJurisdictions(text) {
      return String(text == null ? '' : text).split(/\r?\n/).map(item => item.trim()).filter(Boolean)
    }

    function isHttpUrl(value) {
      try {
        const url = new URL(String(value))
        return url.protocol === 'http:' || url.protocol === 'https:'
      } catch {
        return false
      }
    }

    function formatCheckedAt(value) {
      if (!value) return ''
      try {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return ''
        return date.toLocaleTimeString('zh-CN', { hour12: false })
      } catch {
        return ''
      }
    }

    function describeReme(reme) {
      if (!reme) return '长期记忆状态未知'
      if (reme.state === 'connected') return '长期记忆已连接'
      if (reme.state === 'error') return '长期记忆异常'
      if (reme.state === 'unconfigured') return '长期记忆未配置'
      return '长期记忆未连接'
    }

    function describeRemeShort(reme) {
      if (!reme) return '未检测'
      if (reme.state === 'connected') return '已连接'
      if (reme.state === 'error') return '异常'
      if (reme.state === 'unconfigured') return '未配置'
      if (reme.state === 'disconnected') return '未连接'
      return '未检测'
    }

    function remeTone(reme) {
      if (!reme) return 'idle'
      if (reme.state === 'connected') return 'success'
      if (reme.state === 'error') return 'error'
      if (reme.state === 'unconfigured') return 'idle'
      return 'warn'
    }

    function imCompatible(im) {
      if (!im) return false
      if (Array.isArray(im.accounts) && im.accounts.some(account => account && account.compatible === true)) return true
      return im.compatible === true
    }

    function describeIm(im) {
      if (!im) return 'IM 状态未知'
      if (im.state === 'plugin-inactive') return '检测到 IM Connect 配置，但插件未启用'
      if (im.state === 'not-configured' || (im.configured === false && im.installed === false)) return 'IM 未配置'
      if (im.state === 'ready' || imCompatible(im)) return 'IM 已连接'
      if (im.state === 'incompatible') return '检测到 IM 账号，但不符合条件'
      if (im.state === 'no-account') return 'IM Connect 已启用，还没有账号'
      if (im.state === 'error') return 'IM 状态读取失败'
      return 'IM 未连接'
    }

    function describeImShort(im) {
      if (!im) return '未检测'
      if (im.state === 'plugin-inactive') return '插件未启用'
      if (im.state === 'not-configured' || (im.configured === false && im.installed === false)) return '未配置'
      if (im.state === 'ready' || imCompatible(im)) return '已连接'
      if (im.state === 'incompatible') return '不匹配'
      if (im.state === 'no-account') return '无账号'
      if (im.state === 'error') return '异常'
      return '未连接'
    }

    function imTone(im) {
      if (!im) return 'idle'
      if (im.state === 'error') return 'error'
      if (im.state === 'ready' || imCompatible(im)) return 'success'
      if (im.state === 'plugin-inactive') return 'idle'
      if (im.state === 'incompatible') return 'warn'
      return 'idle'
    }

    function describeImConnectionShort(im) {
      if (!im) return '未检测'
      const compatible = im.state === 'ready' || imCompatible(im)
      if (!compatible) return describeImShort(im)
      return Number(im.dmBindings) > 0 ? '已连接' : '账号已配置'
    }

    function describeRemeDetail(reme) {
      if (!reme) return '尚未检测'
      if (reme.state === 'connected') {
        const checked = formatCheckedAt(reme.checkedAt)
        return checked ? `已连接 · 检查于 ${checked}` : '已连接'
      }
      if (reme.state === 'error') {
        const checked = formatCheckedAt(reme.checkedAt)
        return `${reme.message || '健康检查失败'}${checked ? ` · 检查于 ${checked}` : ''}`
      }
      if (reme.state === 'unconfigured') return '留空表示不接入长期记忆；TA 仍可聊天，但不会长期记住以前的事。'
      return reme.message || '未连接；TA 仍可聊天，但不会长期记住以前的事。'
    }

    function describeImSummary(im) {
      if (!im) return '尚未检测'
      if (im.state === 'plugin-inactive') return '检测到配置；安装并启用 IM Connect 插件后才可使用'
      if (im.state === 'not-configured' || im.configured === false) return '还没有配置 IM Connect'
      if (im.state === 'ready' || imCompatible(im)) return '有兼容的私聊账号'
      if (im.state === 'incompatible') return '检测到账号，但未全部符合条件'
      if (im.state === 'no-account') return '插件已启用，但还没有账号'
      return '还没有可用的 IM 会话'
    }

    /** 整体生命周期：未初始化 / 可用 / 降级可用 / 需要处理 / 转生中。 */
    function overallStatus(status) {
      const lifecycle = status && status.lifecycle
      if (lifecycle === 'reincarnating') {
        return { label: '转生中', tone: 'business', hint: '正在准备新的家；完成后会自动刷新。' }
      }
      if (!status || !status.initialized) {
        return { label: '未初始化', tone: 'idle', hint: '先创建 TA 的家，再写 SOUL；对自己的理解、最近记着的事和对对方的认识会随回顾逐步生成。' }
      }
      const core = status.core && typeof status.core === 'object' ? status.core : {}
      const soul = core.soul && typeof core.soul === 'object' ? core.soul : {}
      const soulBudget = Number(soul.cap) || DEFAULT_PERSONA_BUDGETS.soul
      const problems = []
      if (status.writable === false) problems.push('TA 的家当前不可写')
      if ((Number(soul.chars) || 0) > soulBudget) problems.push('SOUL 超出预算，超出部分不会被注入')
      if (problems.length > 0) {
        return { label: '需要处理', tone: 'error', hint: `${problems.join('；')}。` }
      }
      const gaps = []
      const reme = status.reme
      if (reme && reme.state === 'error') gaps.push(describeReme(reme))
      else if (reme && reme.state && reme.state !== 'connected' && reme.state !== 'unconfigured') gaps.push(describeReme(reme))
      const im = status.im
      if (im && im.configured === true && im.state !== 'plugin-inactive' && !imCompatible(im)) gaps.push(describeIm(im))
      if (gaps.length > 0) {
        return { label: '降级可用', tone: 'warn', hint: `${gaps.join('；')}。补齐后体验更完整，不影响现在聊天。` }
      }
      return { label: '可用', tone: 'success', hint: '本地人格与记忆可用；ReMe、IM 未配置也不影响聊天。' }
    }

    function buildSoulPreview(text, budget) {
      const content = String(text == null ? '' : text).trim()
      if (!content) return '# 我的人格\n（空：实际不会注入这一节）'
      if (content.length > budget) {
        return `# 我的人格\n${content.slice(0, budget)}\n…（超出预算的 ${content.length - budget} 字在注入时被截断）`
      }
      return `# 我的人格\n${content}`
    }

    /** 称呼只保留单行并截到 40 字，与 Host 的归一化保持一致。 */
    function trimAddress(value) {
      return String(value == null ? '' : value)
        .replace(/[\r\n]+/g, ' ')
        .trim()
        .slice(0, ADDRESS_MAX_CHARS)
    }

    function formatDateTime(value) {
      if (!value) return ''
      try {
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return ''
        return date.toLocaleString('zh-CN', { hour12: false })
      } catch {
        return ''
      }
    }

    /** 只展示 revision 的前 8 位，完整值留在 Host 运行记录里。 */
    function formatRevision(value) {
      if (typeof value !== 'string' || !value) return ''
      const hex = value.startsWith('sha256:') ? value.slice('sha256:'.length) : value
      return hex.slice(0, 8)
    }

    function formatMoney(value) {
      if (value == null) return ''
      const number = Number(value)
      return Number.isFinite(number) ? `¥${number.toFixed(3)}` : ''
    }

    function maintenanceRunLabel(value) {
      if (value === 'ok') return '成功'
      if (value === 'partial') return '部分成功'
      if (value === 'failed') return '失败'
      return value ? String(value) : '未知'
    }

    function formatOutingTime(value) {
      if (!value) return ''
      const text = String(value)
      if (/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return text
      try {
        const date = new Date(text)
        if (Number.isNaN(date.getTime())) return ''
        return date.toLocaleTimeString('zh-CN', { hour12: false })
      } catch {
        return ''
      }
    }

    /** 金额格式化：币种跟随 budget.currency（缺省 CNY）。 */
    function formatOutingMoney(value, currency) {
      if (value === null || value === undefined || value === '') return ''
      const number = Number(value)
      if (!Number.isFinite(number)) return ''
      const code = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : 'CNY'
      try {
        return new Intl.NumberFormat('zh-CN', {
          style: 'currency',
          currency: code,
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(number)
      } catch {
        return `¥${number.toFixed(2)}`
      }
    }

    function outingPlanStatusLabel(status) {
      return OUTING_PLAN_STATUS_LABELS[status] || (status ? String(status) : '未计划')
    }

    function outingPlanReasonLabel(reason) {
      if (reason === 'window-ended') return '时间窗已过'
      if (reason === 'limit') return '今日次数已用完'
      if (reason === 'budget') return '金额额度已用完'
      if (reason === 'stale-running') return '上次运行超时'
      if (reason === 'invalid-window') return '时间窗无效'
      return typeof reason === 'string' ? reason : ''
    }

    function outingModeLabel(mode) {
      return OUTING_MODE_LABELS[mode] || (mode ? String(mode) : '')
    }

    function outingSourceLabel(source) {
      return OUTING_SOURCE_LABELS[source] || (source ? String(source) : '')
    }

    /** 今天计划的一句话状态；不包含隐藏候选文本。 */
    function describeOutingPlan(plan) {
      if (!plan) return '今天还没有计划；到时间窗会自动计划，也可以随时“现在出门”。'
      const parts = []
      const at = formatOutingTime(plan.at)
      if (at) parts.push(at)
      parts.push(outingPlanStatusLabel(plan.status))
      if (plan.mode) parts.push(outingModeLabel(plan.mode))
      if (plan.source) parts.push(outingSourceLabel(plan.source))
      if (plan.keyword) parts.push(`下一次关键词：${plan.keyword}`)
      const reason = outingPlanReasonLabel(plan.reason)
      if (reason) parts.push(reason)
      return parts.join(' · ')
    }

    /** 下一次出门关键词 / 随机候选状态行；只显示数量，绝不显示候选词。 */
    function describeOutingToday(outing) {
      if (!outing) return '正在读取出门状态…'
      if (!outing.initialized) return 'TA 的家尚未初始化'
      const plan = outing.today && outing.today.plan
      if (plan && plan.hasHiddenSeeds) {
        const count = Number(plan.hiddenSeedCount)
        return `已随机（隐藏）· ${Number.isFinite(count) ? count : 0} 个候选`
      }
      if (plan && plan.keyword) return `下一次出门关键词：${plan.keyword}`
      return '留空自动'
    }

    /** “现在出门”的禁用原因；空字符串表示可用。 */
    function outingRunBlockedReason(outing) {
      if (!outing) return '正在读取出门状态…'
      if (!outing.initialized) return '先创建 TA 的家，才能出门'
      const today = outing.today || {}
      if (today.active && !today.activeStale) return '已有出门进行中'
      if (today.plan && today.plan.status === 'running') return '已有一个出门会话正在进行'
      const count = Number(today.count)
      const limit = Number(today.limit)
      if (Number.isFinite(count) && Number.isFinite(limit) && count >= limit) return '今天的出门次数已用完'
      const budget = outing.budget || {}
      const remaining = Number(budget.remainingToday)
      if (budget.enabled && Number.isFinite(remaining) && remaining <= 0) return '今天的出门金额额度已用完'
      return ''
    }

    function describeOutingLatest(entry, currency) {
      if (!entry) return '还没有出门记录。'
      const parts = []
      if (entry.date) parts.push(String(entry.date))
      if (entry.keyword) parts.push(String(entry.keyword))
      if (entry.mode) parts.push(outingModeLabel(entry.mode))
      if (entry.source) parts.push(outingSourceLabel(entry.source))
      if (entry.followup) parts.push('有跟进')
      if (entry.path) parts.push(String(entry.path))
      const cost = formatOutingMoney(entry.costCny, currency)
      if (cost) parts.push(cost)
      return parts.length > 0 ? parts.join(' · ') : '还没有出门记录。'
    }

    function describeImMode(mode) {
      return mode === 'reduced' ? 'reduced（简化注入）' : 'owner（视为本人）'
    }

    const IM_REASON_LABELS = {
      CWD_MISMATCH: '工作目录不是这个家',
      CWD_NOT_HOME: '工作目录不是这个家',
      PRESET_MISMATCH: '代理预设不是 ta',
      AGENT_PRESET_MISMATCH: '代理预设不是 ta',
      GROUP_ACCESS_ENABLED: '群聊没有关闭',
      GROUP_ACCESS: '群聊没有关闭',
      PRIVATE_ACCESS_DENIED: '私聊没有放行',
      PRIVATE_ACCESS: '私聊没有放行',
      DISABLED: '账号已停用',
      NOT_BOUND: '会话还没有绑定',
    }

    function imReasonText(reason) {
      if (typeof reason !== 'string' || !reason.trim()) return ''
      const key = reason.trim()
      if (IM_REASON_LABELS[key]) return IM_REASON_LABELS[key]
      return /^[A-Z][A-Z0-9_]*$/.test(key) ? `未满足条件：${key}` : key
    }

    function imAccountReasons(account, home) {
      if (!account || typeof account !== 'object') return []
      // Host 已经返回中文原因时直接展示，避免和本地推断重复。
      if (Array.isArray(account.reasons)) {
        const hostReasons = account.reasons.map(imReasonText).filter(Boolean)
        if (hostReasons.length > 0) return hostReasons
      }
      const reasons = []
      if (home && account.cwd && account.cwd !== home) reasons.push('工作目录不是 TA 的家')
      if (account.agentPreset !== undefined && account.agentPreset !== 'ta') reasons.push('没有使用 ta 预设')
      if (account.groupAccess !== undefined && account.groupAccess !== 'disabled') reasons.push('群聊权限没有关闭')
      if (account.privateAccess !== undefined && account.privateAccess !== 'approved') reasons.push('私聊权限不是仅批准用户')
      if (account.enabled === false) reasons.push('账号已停用')
      return reasons
    }

    function imGuidance(im) {
      if (!im) return '尚未检测到 IM Connect。'
      const accounts = Array.isArray(im.accounts) ? im.accounts : []
      if (im.state === 'plugin-inactive') {
        return '检测到 IM Connect 的配置，但插件当前没有启用。配置会保留；安装并启用插件后，这里才会显示已连接。'
      }
      if (im.state === 'not-configured' || im.configured === false) {
        return '还没有配置 IM Connect。安装插件后，新建一个工作目录为 TA 的家、预设为 ta、只开放私聊的账号，就能在 IM 里找到 TA。'
      }
      if (im.installed === false) {
        return 'IM Connect 当前不可用。配置会保留，启用插件后即可使用。'
      }
      if (imCompatible(im)) return '已经有一个兼容的私聊账号，可以在 IM 里直接找 TA。'
      if (accounts.length === 0) {
        return '还没有 IM 会话。在 IM Connect 新建一个工作目录为 TA 的家、预设为 ta、只开放私聊的账号。'
      }
      return '检测到账号，但还没有全部满足条件。下面列出了每项原因；可以在 IM Connect 里调整，或新建一个兼容账号。'
    }

    // ===== 2. 样式 =====

    const TA_CSS = `
.ta-root{position:relative;box-sizing:border-box;width:100%;max-width:900px;margin:0 auto;padding:4px 2px 36px;color:inherit;container-type:inline-size;animation:ta-fade-in .25s ease both}
.ta-root *,.ta-root *::before,.ta-root *::after{box-sizing:border-box}
.ta-root button,.ta-root input,.ta-root textarea,.ta-root select{font-family:inherit}
.ta-root :focus-visible{outline:2px solid var(--dsw-alias-brand-primary,currentColor);outline-offset:2px}
.ta-panel{display:block}
.ta-panel[hidden]{display:none}
.ta-page{display:grid;gap:14px;animation:ta-rise-in .3s cubic-bezier(.22,1,.36,1) both}

/* 顶部 SegmentedTabs */
.ta-tabs{display:flex;gap:3px;padding:3px;margin:0 0 15px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent);overflow-x:auto;scrollbar-width:none}
.ta-tabs::-webkit-scrollbar{display:none}
.ta-tab{flex:1 0 auto;min-width:78px;height:30px;padding:0 14px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-tertiary,inherit);font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap;transition:background .2s,color .2s,border-color .2s,box-shadow .2s}
.ta-tab:hover{color:var(--dsw-alias-label-primary,inherit)}
.ta-tab.is-active{background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-layer-2,transparent));border-color:var(--dsw-alias-border-l2,transparent);color:var(--dsw-alias-label-primary,inherit);font-weight:600;box-shadow:0 2px 8px -4px var(--dsw-alias-border-l2,transparent)}

/* 页头 */
.ta-page-head{margin:2px 0 0}
.ta-overline{display:block;font-size:10.5px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-secondary,inherit));opacity:.92}
.ta-h1{margin:5px 0 0;font-size:21px;font-weight:700;letter-spacing:-.01em;line-height:1.25}
.ta-desc{margin:7px 0 0;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit));max-width:62ch}

/* 卡片与栅格 */
.ta-card{min-width:0;padding:18px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,transparent));border-radius:16px;background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.ta-card-head-main{min-width:0}
.ta-card-head-side{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ta-card-title{margin:0;font-size:14px;font-weight:650;letter-spacing:.01em;line-height:1.35}
.ta-card-desc{margin:4px 0 0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary,inherit))}
.ta-card-body{display:grid;gap:12px;margin-top:14px}
.ta-grid{display:grid;gap:14px;min-width:0}
.ta-grid--2{grid-template-columns:repeat(2,minmax(0,1fr))}
.ta-grid--2 > .ta-card{align-content:start}
.ta-grid > .ta-card{min-width:0}
.ta-grid--full{grid-column:1 / -1}

/* 服务就绪条 */
.ta-ready{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;min-width:0}
.ta-ready-item{display:flex;align-items:center;gap:9px;min-width:0;padding:11px 13px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,transparent));border-radius:12px;background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-dot{width:8px;height:8px;flex:none;border-radius:50%;background:var(--dsw-alias-label-quaternary,var(--dsw-alias-label-tertiary,currentColor))}
.ta-ready-item.is-success .ta-dot{background:var(--dsw-alias-state-success-primary,currentColor)}
.ta-ready-item.is-warn .ta-dot{background:var(--dsw-alias-state-warn-primary,currentColor)}
.ta-ready-item.is-error .ta-dot{background:var(--dsw-alias-state-error-primary,currentColor)}
.ta-ready-text{display:grid;gap:1px;min-width:0}
.ta-ready-label{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-ready-value{font-size:12.5px;font-weight:600}
.ta-ready-detail{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* badge */
.ta-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:999px;background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-secondary,inherit);font-size:11.5px;font-weight:600;line-height:1.6;white-space:nowrap}
.ta-badge-dot{width:6px;height:6px;flex:none;border-radius:50%;background:currentColor}
.ta-badge--success{color:var(--dsw-alias-state-success-primary,inherit);border-color:var(--dsw-alias-state-success-secondary,var(--dsw-alias-border-l2,transparent))}
.ta-badge--warn{color:var(--dsw-alias-state-warn-primary,inherit);border-color:var(--dsw-alias-state-warn-secondary,var(--dsw-alias-border-l2,transparent))}
.ta-badge--error{color:var(--dsw-alias-state-error-primary,inherit);border-color:var(--dsw-alias-state-error-secondary,var(--dsw-alias-border-l2,transparent))}
.ta-badge--business{color:var(--dsw-alias-state-business-primary,inherit);border-color:var(--dsw-alias-border-l2,transparent)}
.ta-badge--idle{color:var(--dsw-alias-label-tertiary,inherit);border-color:var(--dsw-alias-border-l2,transparent)}
.ta-file-badge{display:inline-flex;align-items:center;padding:2px 8px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:999px;background:var(--dsw-alias-bg-layer-2,transparent);color:var(--dsw-alias-label-tertiary,inherit);font-size:11px;font-weight:600;letter-spacing:.03em;white-space:nowrap}

/* 按钮 */
.ta-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:34px;padding:0 14px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,transparent));border-radius:10px;background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-layer-2,transparent));color:inherit;font-size:12.5px;font-weight:550;cursor:pointer;white-space:nowrap;transition:transform .18s ease,box-shadow .18s ease,background .18s ease,border-color .18s ease,opacity .18s ease}
.ta-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,transparent);border-color:var(--dsw-alias-border-l1,var(--dsw-alias-border-l2,transparent));transform:translateY(-1px)}
.ta-btn:active:not(:disabled){transform:none}
.ta-btn:disabled{opacity:.5;cursor:not-allowed}
.ta-btn--primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,transparent));border-color:var(--dsw-alias-brand-primary,transparent);color:var(--dsw-alias-brand-text,var(--dsw-alias-label-primary-foreground,currentColor))}
.ta-btn--primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary,transparent));border-color:var(--dsw-alias-brand-primary,transparent)}
.ta-btn--ghost{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary,inherit);font-weight:500}
.ta-btn--ghost:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,transparent);border-color:transparent}
.ta-btn--danger{background:var(--dsw-alias-state-error-primary,transparent);border-color:transparent;color:var(--dsw-alias-label-on-color,var(--dsw-alias-label-primary-foreground,currentColor))}
.ta-spinner{width:12px;height:12px;flex:none;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:ta-spin .7s linear infinite}
.ta-actions{display:flex;align-items:center;gap:9px;flex-wrap:wrap;min-width:0}
.ta-actions-end{margin-left:auto}

/* notice */
.ta-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent);font-size:12px;line-height:1.55;min-width:0}
.ta-notice-main{min-width:0;flex:1}
.ta-notice-title{display:block;margin-bottom:2px;font-size:12.5px;font-weight:650;color:var(--dsw-alias-label-primary,inherit)}
.ta-notice-text{color:var(--dsw-alias-label-secondary,inherit);overflow-wrap:anywhere}
.ta-notice-action{flex:none}
.ta-notice--success{border-color:var(--dsw-alias-state-success-secondary,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-notice--success .ta-notice-title{color:var(--dsw-alias-state-success-primary,inherit)}
.ta-notice--warn{border-color:var(--dsw-alias-state-warn-secondary,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-notice--warn .ta-notice-title{color:var(--dsw-alias-state-warn-primary,inherit)}
.ta-notice--error{border-color:var(--dsw-alias-state-error-secondary,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-notice--error .ta-notice-title{color:var(--dsw-alias-state-error-primary,inherit)}
.ta-notice--info{border-color:var(--dsw-alias-border-l2,transparent)}

/* 文字 */
.ta-text{margin:0;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary,inherit)}
.ta-hint{margin:0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-muted{font-size:11.5px;line-height:1.55;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-subtitle{margin:0;font-size:13px;font-weight:650;line-height:1.4}
.ta-ok-text{color:var(--dsw-alias-state-success-primary,inherit);font-size:11.5px}
.ta-warn-text{color:var(--dsw-alias-state-warn-primary,inherit);font-size:11.5px}
.ta-error-text{color:var(--dsw-alias-state-error-primary,inherit);font-size:11.5px}
.ta-callout{padding:11px 12px;border:1px dashed var(--dsw-alias-border-l2,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent);font-size:11.5px;line-height:1.6;color:var(--dsw-alias-label-secondary,inherit);min-width:0}
.ta-callout strong{display:block;margin-bottom:3px;color:var(--dsw-alias-label-primary,inherit);font-size:12px}
.ta-callout .ta-hint{overflow-wrap:anywhere}

/* 表单 */
.ta-field{display:grid;gap:6px;min-width:0}
.ta-label{font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary,inherit)}
.ta-input,.ta-textarea{width:100%;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,transparent));border-radius:9px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font-size:12.5px;outline:none;transition:border-color .2s}
.ta-input:focus,.ta-textarea:focus{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2,transparent))}
.ta-input:disabled,.ta-textarea:disabled{opacity:.6;cursor:not-allowed}
.ta-input::placeholder,.ta-textarea::placeholder{color:var(--dsw-alias-label-quaternary,var(--dsw-alias-label-tertiary,inherit))}
.ta-input--number{max-width:150px}
.ta-textarea{min-height:120px;resize:vertical;line-height:1.55}
.ta-textarea--tall{min-height:200px}
.ta-inline{display:flex;align-items:center;gap:9px;flex-wrap:wrap;min-width:0}
.ta-inline .ta-input{width:auto;max-width:130px}
.ta-inline .ta-input--grow{flex:1 1 180px;max-width:none}
.ta-select{width:100%;max-width:260px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,var(--dsw-alias-border-l1,transparent));border-radius:9px;background:var(--dsw-alias-bg-layer-1,transparent);color:inherit;font-size:12.5px;outline:none;transition:border-color .2s}
.ta-select:focus{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2,transparent))}
.ta-select:disabled{opacity:.6;cursor:not-allowed}
.ta-check-row{display:flex;flex-wrap:wrap;gap:2px 18px;min-width:0}
.ta-check-row .ta-check{padding:4px 0}
.ta-outing-block{display:grid;gap:8px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent);min-width:0}
.ta-counter{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit);min-width:0}
.ta-counter-warn{color:var(--dsw-alias-state-warn-primary,inherit)}
.ta-counter-error{color:var(--dsw-alias-state-error-primary,inherit)}
.ta-prompt-group{display:grid;gap:6px;min-width:0}
.ta-prompt-group-title{margin:6px 0 0;font-size:12px;font-weight:650;color:var(--dsw-alias-label-secondary,inherit)}
.ta-prompt-group-desc{margin:0 0 2px;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-prompt-row{display:flex;align-items:center;gap:8px;width:100%;min-width:0;padding:9px 11px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .2s,background .2s}
.ta-prompt-row:hover{border-color:var(--dsw-alias-border-l2,transparent);background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-prompt-row.is-open{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-prompt-row-title{flex:1 1 auto;min-width:0;font-size:12.5px;font-weight:600;overflow-wrap:anywhere}
.ta-prompt-state{flex:none;font-size:11px;font-weight:600;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-prompt-state.is-custom{color:var(--dsw-alias-brand-primary,var(--dsw-alias-label-secondary,inherit))}
.ta-prompt-chevron{flex:none;font-size:10px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-prompt-editor{display:grid;gap:10px;padding:12px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-1,transparent);min-width:0}
.ta-prompt-contract{display:grid;gap:5px;min-width:0}
.ta-prompt-contract strong{font-size:11.5px;font-weight:650;color:var(--dsw-alias-label-secondary,inherit)}
.ta-prompt-contract pre,.ta-prompt-preview{margin:0;padding:10px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:9px;background:var(--dsw-alias-bg-layer-2,transparent);font-size:11px;line-height:1.55;white-space:pre-wrap;overflow-wrap:anywhere;max-height:260px;overflow:auto}
.ta-prompt-preview{font-family:inherit}
.ta-prompt-history{display:grid;gap:6px;min-width:0}
.ta-prompt-history-item{display:flex;align-items:center;gap:8px;justify-content:space-between;padding:7px 9px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:9px;background:var(--dsw-alias-bg-layer-2,transparent);font-size:11.5px;min-width:0}
.ta-prompt-history-meta{min-width:0;color:var(--dsw-alias-label-tertiary,inherit);overflow-wrap:anywhere}
.ta-check{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:9px;padding:8px 0;cursor:pointer}
.ta-check input[type="checkbox"]{width:15px;height:15px;margin:3px 0 0;accent-color:var(--dsw-alias-brand-primary,currentColor)}
.ta-check-copy{display:grid;gap:2px;min-width:0}
.ta-divider{border:0;border-top:1px solid var(--dsw-alias-border-l2,transparent);margin:2px 0}
.ta-scope{display:grid;gap:2px;padding:8px 12px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent)}
.ta-action-block{display:grid;gap:10px;margin-top:4px}
.ta-check-title{font-size:12.5px;font-weight:600}
.ta-check-hint{font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary,inherit)}

/* toggle */
.ta-toggle-row{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:9px 0;border-bottom:1px solid var(--dsw-alias-border-l1,transparent)}
.ta-toggle-row:last-child{border-bottom:0}
.ta-toggle-copy{display:grid;gap:2px;min-width:0}
.ta-toggle-label{font-size:12.5px;font-weight:550}
.ta-toggle{position:relative;flex:none;width:40px;height:23px;margin-top:2px;padding:0;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:999px;background:var(--dsw-alias-bg-layer-2,transparent);cursor:pointer;transition:background .24s,border-color .24s}
.ta-toggle:disabled{opacity:.55;cursor:not-allowed}
.ta-toggle-knob{position:absolute;top:2px;left:2px;width:17px;height:17px;border-radius:50%;background:var(--dsw-alias-label-secondary,currentColor);transition:transform .24s cubic-bezier(.22,1,.36,1),background .24s}
.ta-toggle.is-on{background:var(--dsw-alias-brand-primary,transparent);border-color:var(--dsw-alias-brand-primary,transparent)}
.ta-toggle.is-on .ta-toggle-knob{transform:translateX(17px);background:var(--dsw-alias-brand-text,var(--dsw-alias-label-primary-foreground,currentColor))}

/* facts / 统计 */
.ta-facts{display:grid;gap:8px;margin:0;min-width:0}
.ta-fact{display:grid;grid-template-columns:82px minmax(0,1fr);gap:10px;align-items:baseline;min-width:0}
.ta-fact-label{margin:0;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-fact-value{margin:0;font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.ta-status-hero{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-status-line{display:flex;align-items:center;gap:9px;flex-wrap:wrap;font-size:12px;min-width:0}
.ta-connect-block{display:grid;gap:6px;min-width:0}
.ta-status-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,inherit)}
.ta-usage-bar{display:grid;gap:6px;min-width:0}
.ta-usage-bar-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:12px}
.ta-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2,transparent));overflow:hidden}
.ta-bar-fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,currentColor)}
.ta-bar-fill.is-over{background:var(--dsw-alias-state-warn-primary,currentColor)}

/* 折叠“TA 的家” */
.ta-fold{display:grid;gap:0;min-width:0}
.ta-fold-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;width:100%;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .2s,background .2s}
.ta-fold-head:hover{border-color:var(--dsw-alias-border-l1,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-task-list{display:flex;flex-direction:column;gap:8px}
.ta-task-row{border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent);overflow:hidden}
.ta-task-row.is-open{border-color:var(--dsw-alias-brand-primary,var(--dsw-alias-border-l2,transparent))}
.ta-task-row-head{display:flex;align-items:center;gap:10px;width:100%;padding:12px 14px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.ta-task-row-head:hover{background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-task-row-main{display:flex;flex-direction:column;gap:3px;flex:1 1 auto;min-width:0}
.ta-task-row-title{font-size:13px;font-weight:650}
.ta-task-row-mode{flex:0 0 auto;font-size:11px;color:var(--dsw-alias-label-secondary,inherit);opacity:.75}
.ta-task-detail{padding:2px 14px 16px;border-top:1px solid var(--dsw-alias-border-l1,transparent)}
.ta-task-meta{display:flex;gap:14px;flex-wrap:wrap;padding:10px 0;font-size:11.5px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-task-stages{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
.ta-task-chip{display:inline-flex;gap:4px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:999px;font-size:11px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-task-group,.ta-task-material{padding:12px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-1,transparent);margin-bottom:10px}
.ta-task-material>summary{list-style:none;cursor:pointer}
.ta-task-material>summary::-webkit-details-marker{display:none}
.ta-task-section-head{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:default}
.ta-task-section-title{font-size:12.5px;font-weight:650}
.ta-task-prompt{border-top:1px solid var(--dsw-alias-border-l1,transparent);padding:7px 0}
.ta-task-prompt:first-of-type{border-top:0}
.ta-task-prompt>summary{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;font-size:12px;list-style:none}
.ta-task-prompt>summary::-webkit-details-marker{display:none}
.ta-task-prompt-items{display:flex;flex-direction:column;gap:4px;padding:7px 0 2px}
.ta-task-prompt-item{display:flex;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-task-prompt-name{min-width:0;overflow-wrap:anywhere}
.ta-task-edit{margin-top:7px;height:28px;padding:0 10px;font-size:11.5px}
.ta-task-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:9px 12px;margin:9px 0}
.ta-task-types{display:flex;gap:8px;flex-wrap:wrap;padding:4px 0}
.ta-task-check{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;white-space:nowrap}
.ta-task-check input{width:auto;margin:0}
.ta-task-actions,.ta-task-preview-bar{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.ta-task-message{margin:8px 0 0;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-task-warning{margin:6px 0;font-size:11.5px;color:var(--dsw-alias-state-warning-primary,inherit)}
.ta-task-loading{padding:14px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-task-preview{margin-top:12px;border-top:1px solid var(--dsw-alias-border-l1,transparent);padding-top:10px}
.ta-task-preview-meta{display:flex;align-items:center;gap:8px;justify-content:space-between;margin-bottom:8px}
.ta-task-sections{display:flex;flex-direction:column;gap:6px}
.ta-task-stage{margin-top:9px;padding:9px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:10px}
.ta-task-stage-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.ta-task-stage-title{font-size:12px;font-weight:650}
.ta-task-preview-section{border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:9px;background:var(--dsw-alias-bg-layer-2,transparent);overflow:hidden}
.ta-task-preview-section>summary{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 9px;cursor:pointer;font-size:11.5px;list-style:none}
.ta-task-preview-section>summary::-webkit-details-marker{display:none}
.ta-task-role{font-size:10.5px;color:var(--dsw-alias-label-secondary,inherit);opacity:.8}
.ta-task-pre{max-height:320px;overflow:auto;margin:0;padding:9px;border-top:1px solid var(--dsw-alias-border-l1,transparent);font:11px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
.ta-task-empty{margin-top:8px;font-size:11px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-task-empty summary{cursor:pointer}
.ta-task-recipe-paths{display:flex;flex-direction:column;gap:10px;margin-top:10px}
.ta-task-recipe-top{display:flex;justify-content:flex-end;margin:-4px 0 2px}
.ta-task-collapsed{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.ta-task-recipe-group{padding:11px 12px;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent)}
.ta-task-recipe-group .ta-task-recipe-group{border:0;background:transparent;padding:0}
.ta-task-recipe-path{border-top:1px solid var(--dsw-alias-border-l1,transparent);padding:7px 0}
.ta-task-recipe-path:first-of-type{border-top:0}
.ta-task-recipe-path>summary{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;font-size:12px;font-weight:600;list-style:none}
.ta-task-recipe-path>summary::-webkit-details-marker{display:none}
.ta-task-block-list{display:flex;flex-direction:column;gap:5px;padding:7px 0 2px}
.ta-task-block{border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:9px;background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-task-block.is-locked{background:var(--dsw-alias-bg-layer-2,transparent);opacity:.82}
.ta-task-block-main{display:flex;align-items:center;gap:7px;padding:5px 7px;flex-wrap:wrap}
.ta-task-block-check{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;cursor:pointer}
.ta-task-block-check input{width:auto;margin:0}
.ta-task-block-title{font-size:11.5px;overflow-wrap:anywhere}
.ta-task-block-role{font-size:10px;color:var(--dsw-alias-label-tertiary,inherit);opacity:.8}
.ta-task-block-lock{font-size:10px;color:var(--dsw-alias-label-secondary,inherit);opacity:.75}
.ta-task-block-actions{display:flex;gap:2px;margin-left:auto}
.ta-task-icon-btn{display:inline-flex;align-items:center;justify-content:center;min-width:22px;height:22px;padding:0 5px;border:1px solid transparent;border-radius:6px;background:transparent;color:inherit;font:11px/1 inherit;cursor:pointer;opacity:.7}
.ta-task-icon-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2,transparent);border-color:var(--dsw-alias-border-l1,transparent);opacity:1}
.ta-task-icon-btn:disabled{opacity:.3;cursor:not-allowed}
.ta-task-block-detail{padding:2px 8px 8px;border-top:1px solid var(--dsw-alias-border-l1,transparent)}
.ta-task-extra{margin:9px 0;border:1px solid var(--dsw-alias-border-l1,transparent);border-radius:10px;padding:8px 10px;background:var(--dsw-alias-bg-layer-2,transparent)}
.ta-task-extra>summary{cursor:pointer;font-size:12px;font-weight:600;list-style:none}
.ta-task-extra>summary::-webkit-details-marker{display:none}
.ta-task-extra .ta-card{padding:0;border:0;background:transparent;border-radius:0}
.ta-raw-prompts{margin-top:4px}
.ta-raw-prompts>summary{cursor:pointer;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,inherit);padding:8px 2px;list-style:none}
.ta-raw-prompts>summary::-webkit-details-marker{display:none}
.ta-fold-icon{display:grid;place-items:center;width:16px;height:16px;flex:none;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-fold-path{flex:1 1 180px;min-width:0;font-size:12.5px;overflow-wrap:anywhere}
.ta-status-path{display:inline-flex;align-items:flex-start;gap:5px;min-width:0;max-width:100%;color:inherit}
.ta-status-path > svg{flex:none;margin-top:2px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-status-path > span{min-width:0;overflow-wrap:anywhere}
.ta-fold-action{margin-left:auto;font-size:12px;color:var(--dsw-alias-brand-text,var(--dsw-alias-brand-primary,inherit))}
.ta-fold-chevron{font-size:10px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-fold-body{display:grid;gap:12px;margin-top:12px;animation:ta-rise-in .28s cubic-bezier(.22,1,.36,1) both}
.ta-lifecycle{display:grid;gap:10px;padding-top:2px}
.ta-lifecycle + .ta-lifecycle{padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2,transparent)}
.ta-danger-box{display:grid;gap:8px;padding:11px 12px;border:1px solid var(--dsw-alias-state-error-secondary,var(--dsw-alias-border-l2,transparent));border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent)}

/* 人设 */
.ta-persona-list{display:grid;gap:10px;padding-left:16px;margin:0;font-size:11px;line-height:1.6;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-preview-box{display:grid;gap:8px;padding:11px 12px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent)}
.ta-preview{margin:0;max-height:250px;overflow:auto;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-secondary,inherit);font-family:ui-monospace,"Cascadia Mono","SF Mono",Consolas,"Courier New",monospace;font-size:11.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word}

/* IM 账号 */
.ta-accounts{list-style:none;margin:0;padding:0;display:grid;gap:8px;min-width:0}
.ta-account{display:grid;gap:5px;min-width:0;padding:9px 10px;border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2,transparent));border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent)}
.ta-account-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.ta-reasons{margin:0;padding-left:16px;font-size:11px;line-height:1.6;color:var(--dsw-alias-state-warn-primary,inherit)}

/* 花销卡 */
.ta-usage-top{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.ta-usage-money{font-size:18px;font-weight:700;line-height:1.2}
.ta-usage-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-usage-links{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:8px;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-link{color:inherit;text-decoration:underline}
.ta-link--danger{background:none;border:0;padding:0;font:inherit;cursor:pointer;color:var(--dsw-alias-state-error-primary,inherit)}
.ta-usage-reset{display:grid;gap:8px;margin-top:10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:10px;background:var(--dsw-alias-bg-layer-2,transparent)}
.ta-usage-rows{display:grid;gap:4px;margin-top:10px;font-size:11px;color:var(--dsw-alias-label-secondary,inherit)}
.ta-usage-row{display:flex;justify-content:space-between;gap:12px;min-width:0}

/* 窄屏 */
@container (max-width:760px){
  .ta-grid--2{grid-template-columns:1fr}
  .ta-ready{grid-template-columns:1fr}
  .ta-card{padding:15px;border-radius:14px}
  .ta-h1{font-size:18px}
  .ta-desc{font-size:12px}
  .ta-tab{min-width:72px;padding:0 12px}
  .ta-fact{grid-template-columns:74px minmax(0,1fr)}
}
@container (max-width:440px){
  .ta-page{gap:11px}
  .ta-card{padding:13px}
  .ta-toggle-row{gap:10px}
  .ta-notice{align-items:flex-start;flex-direction:column}
  .ta-notice-action{align-self:flex-start}
}

/* 动效 */
@keyframes ta-fade-in{from{opacity:0}to{opacity:1}}
@keyframes ta-rise-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes ta-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){
  .ta-root *,.ta-root *::before,.ta-root *::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}
`

    // ===== 3. API 基础 =====

    class ApiError extends Error {
      constructor(message, options = {}) {
        super(message)
        this.name = 'ApiError'
        this.status = Number(options.status) || 0
        this.code = options.code || ''
        this.cancelled = options.cancelled === true
        this.unavailable = options.unavailable === true
        this.network = options.network === true
        this.timeout = options.timeout === true
      }
    }

    function errorMessage(cause) {
      if (cause instanceof Error && cause.message) return cause.message
      if (typeof cause === 'string' && cause) return cause
      return '操作失败，请重试'
    }

    async function requestJson(path, options = {}) {
      const init = {
        method: options.method || 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        signal: options.signal,
      }
      if (options.body !== undefined) {
        init.headers = { 'content-type': 'application/json' }
        init.body = JSON.stringify(options.body)
      }
      let response
      try {
        response = await fetch(`${API_ROOT}${path}`, init)
      } catch (cause) {
        if (cause && cause.name === 'AbortError') throw new ApiError('请求已取消', { cancelled: true })
        throw new ApiError('网络连接失败，请检查网络或 Host 服务后重试', { network: true })
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (response.status === 404) {
        throw new ApiError(
          (payload && payload.error && payload.error.message) || '设置接口不可用，请确认 dsh-ta 设置服务已挂载',
          { status: 404, code: 'NOT_FOUND', unavailable: true },
        )
      }
      if (!response.ok || (payload && payload.ok === false)) {
        throw new ApiError(
          (payload && payload.error && payload.error.message) || `请求失败（HTTP ${response.status}）`,
          { status: response.status, code: (payload && payload.error && payload.error.code) || '' },
        )
      }
      if (!payload || typeof payload !== 'object') {
        throw new ApiError('设置接口返回了无法识别的响应，请重试', { status: response.status })
      }
      return payload && payload.ok !== undefined ? payload.data : payload
    }

    // ===== 4. 通用 hooks =====

    function useAlive() {
      const alive = React.useRef(true)
      React.useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])
      return alive
    }

    /** 每个请求独立 AbortController + 8s 超时；组件卸载时终止全部请求。 */
    function useApi() {
      const alive = useAlive()
      const controllers = React.useRef(new Set())
      React.useEffect(() => () => {
        for (const controller of controllers.current) controller.abort()
        controllers.current.clear()
      }, [])

      const call = React.useCallback(async (path, options = {}) => {
        const controller = new AbortController()
        controllers.current.add(controller)
        let timedOut = false
        const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : REQUEST_TIMEOUT_MS
        const timer = setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
        try {
          return await requestJson(path, { ...options, signal: controller.signal })
        } catch (cause) {
          if (timedOut) throw new ApiError('请求超时，请检查网络后重试', { timeout: true, code: 'TIMEOUT' })
          if (controller.signal.aborted) throw new ApiError('请求已取消', { cancelled: true })
          throw cause
        } finally {
          clearTimeout(timer)
          controllers.current.delete(controller)
        }
      }, [])

      return { call, alive }
    }

    /**
     * 一个 GET 资源的 loading / ready / error / unavailable 状态。
     * 刷新失败时保留旧数据，页面不闪空。
     */
    function useResource(path, call, alive) {
      const [state, setState] = React.useState({ phase: 'loading', data: null, error: '', code: '', version: 0 })
      const generation = React.useRef(0)
      const load = React.useCallback(async () => {
        const id = ++generation.current
        setState(previous => previous.data
          ? { ...previous, error: '', code: '' }
          : { phase: 'loading', data: null, error: '', code: '', version: previous.version || 0 })
        try {
          const data = await call(path)
          if (!alive.current || id !== generation.current) return
          setState(previous => ({
            phase: 'ready',
            data,
            error: '',
            code: '',
            version: (previous.version || 0) + 1,
          }))
        } catch (cause) {
          if (!alive.current || id !== generation.current) return
          if (cause && cause.cancelled) return
          setState(previous => ({
            phase: cause && cause.unavailable ? 'unavailable' : 'error',
            data: previous.data,
            error: errorMessage(cause),
            code: cause && cause.code ? cause.code : '',
            version: previous.version || 0,
          }))
        }
      }, [path, call, alive])
      React.useEffect(() => {
        void load()
      }, [load])
      return [state, load]
    }

    /**
     * configForms 中 dsh-ta 节点的读取 / 编辑 / 保存状态。
     * 配置页的 ReMe / IM 字段与高级页各自持有一份 draft，
     * 但共用同一个 configForms 节点；保存时只提交自己负责的字段。
     */
    function useConfigForm(configForms) {
      const alive = useAlive()
      const [form, setForm] = React.useState(null)
      const [phase, setPhase] = React.useState('loading')
      const [message, setMessage] = React.useState('')
      const [error, setError] = React.useState('')
      const [draft, setDraft] = React.useState(null)
      const [baseline, setBaseline] = React.useState(null)
      const [jurisdictionText, setJurisdictionTextState] = React.useState(ADVANCED_DEFAULTS.jurisdictions.join('\n'))
      const [saving, setSaving] = React.useState(false)
      const [reloadToken, setReloadToken] = React.useState(0)
      const savingRef = React.useRef(false)
      const editingRef = React.useRef(false)

      React.useEffect(() => {
        if (!configForms) {
          setPhase('unavailable')
          setMessage('配置服务不可用。')
          return undefined
        }
        let bound
        try {
          bound = configForms.get('dsh-ta')
          setForm(bound)
        } catch (cause) {
          setPhase('unavailable')
          setMessage(errorMessage(cause))
          return undefined
        }
        if (!bound) {
          setPhase('unavailable')
          setMessage('当前 profile 没有提供 dsh-ta 配置。')
          return undefined
        }
        let ready = false
        const timeout = setTimeout(() => {
          if (!ready) {
            setPhase('unavailable')
            setMessage('读取配置超时，请刷新页面重试。')
          }
        }, 10000)
        const read = () => {
          let snapshot
          try {
            snapshot = bound.getSnapshot()
          } catch {
            return
          }
          if (snapshot.status === 'unavailable') {
            ready = true
            setPhase('unavailable')
            setMessage('当前 profile 没有提供 dsh-ta 配置。')
            return
          }
          if (snapshot.status === 'loading' && !snapshot.value) return
          if (!snapshot.value) return
          if (savingRef.current || editingRef.current) return
          const next = {}
          for (const name of CONFIG_FIELDS) {
            next[name] = snapshot.value[name] !== undefined ? snapshot.value[name] : ADVANCED_DEFAULTS[name]
          }
          setDraft(next)
          setBaseline(next)
          setJurisdictionTextState((Array.isArray(next.jurisdictions)
            ? next.jurisdictions
            : ADVANCED_DEFAULTS.jurisdictions).join('\n'))
          ready = true
          setPhase('ready')
          setError('')
        }
        read()
        const unsubscribe = bound.subscribe(read)
        return () => {
          clearTimeout(timeout)
          unsubscribe()
        }
      }, [configForms, reloadToken])

      const clearNotices = React.useCallback(() => {
        setMessage('')
        setError('')
      }, [])

      const showError = React.useCallback(text => {
        setMessage('')
        setError(String(text || '操作失败，请重试'))
      }, [])

      const showMessage = React.useCallback(text => {
        setError('')
        setMessage(String(text || ''))
      }, [])

      const update = React.useCallback((name, value) => {
        if (savingRef.current) return
        editingRef.current = true
        setDraft(previous => previous ? { ...previous, [name]: value } : previous)
        setMessage('')
        setError('')
      }, [])

      const setJurisdictionText = React.useCallback(value => {
        if (savingRef.current) return
        editingRef.current = true
        setJurisdictionTextState(value)
        setMessage('')
        setError('')
      }, [])

      const replaceDraft = React.useCallback(next => {
        if (!next || savingRef.current) return
        editingRef.current = true
        setDraft({ ...next })
        setMessage('')
        setError('')
      }, [])

      const reload = React.useCallback(() => {
        editingRef.current = false
        setPhase('loading')
        setMessage('')
        setError('')
        setReloadToken(value => value + 1)
      }, [])

      const resetAll = React.useCallback(() => {
        if (!baseline || savingRef.current) return
        editingRef.current = false
        setDraft({ ...baseline })
        setJurisdictionTextState((Array.isArray(baseline.jurisdictions)
          ? baseline.jurisdictions
          : ADVANCED_DEFAULTS.jurisdictions).join('\n'))
        setMessage('')
        setError('')
      }, [baseline])

      const save = React.useCallback(async options => {
        const fields = Array.isArray(options && options.fields) ? options.fields : []
        const target = (options && options.target) || draft
        if (!form || !target || !baseline || savingRef.current) return false
        let snapshot
        try {
          snapshot = form.getSnapshot()
        } catch {
          setError('配置状态不可用，请刷新页面重试。')
          return false
        }
        if (snapshot.writable === false) {
          setError('当前 profile 不允许写入配置。')
          return false
        }
        const changed = fields.filter(name => JSON.stringify(target[name]) !== JSON.stringify(baseline[name]))
        if (changed.length === 0) {
          setMessage('没有修改。')
          setError('')
          return true
        }
        savingRef.current = true
        setSaving(true)
        setMessage('正在保存…')
        setError('')
        try {
          const ops = changed.map(name => ({ op: 'set', path: [name], value: target[name] }))
          const accepted = await form.mutate(ops, snapshot.revision)
          if (!accepted) throw new Error('宿主拒绝了这次配置写入。')
          if (!alive.current) return true
          editingRef.current = false
          const patch = {}
          for (const name of changed) patch[name] = target[name]
          setDraft(previous => previous ? { ...previous, ...patch } : target)
          setBaseline(previous => previous ? { ...previous, ...patch } : target)
          setMessage((options && options.successMessage) || '已保存。配置已即时生效。')
          return true
        } catch (cause) {
          if (alive.current) setError(errorMessage(cause))
          return false
        } finally {
          savingRef.current = false
          if (alive.current) setSaving(false)
        }
      }, [form, draft, baseline, alive])

      return {
        phase,
        message,
        error,
        draft,
        baseline,
        saving,
        jurisdictionText,
        update,
        setJurisdictionText,
        replaceDraft,
        resetAll,
        reload,
        save,
        clearNotices,
        showError,
        showMessage,
      }
    }

    // 插件 apply：所有页面组件都定义在这里，只把槽位注册出去。

    function apply(ctx) {
      const uiWorkspace = ctx.uiWorkspace || ctx.get('uiWorkspace')
      const workspaces = ctx.workspaces || ctx.get('workspaces')
      const configForms = ctx.configForms || ctx.get('configForms')

      // ===== 5. 通用组件 =====

      function ActionButton({ variant = 'secondary', busy = false, disabled = false, className, children, ...rest }) {
        const blocked = Boolean(disabled || busy)
        const classes = `ta-btn ta-btn--${variant}${className ? ` ${className}` : ''}`
        return h('button', {
          type: 'button',
          ...rest,
          disabled: blocked,
          'aria-busy': busy || undefined,
          className: classes,
        },
        busy ? h('span', { className: 'ta-spinner', 'aria-hidden': true }) : null,
        children)
      }

      function Badge({ tone = 'idle', children }) {
        return h('span', { className: `ta-badge ta-badge--${tone}` },
          h('span', { className: 'ta-badge-dot', 'aria-hidden': true }),
          children)
      }

      function Notice({ tone = 'info', title, action, children }) {
        return h('div', {
          className: `ta-notice ta-notice--${tone}`,
          role: tone === 'error' ? 'alert' : 'status',
          'aria-live': tone === 'error' ? 'assertive' : 'polite',
        },
        h('div', { className: 'ta-notice-main' },
          title ? h('strong', { className: 'ta-notice-title' }, title) : null,
          h('div', { className: 'ta-notice-text' }, children)),
        action ? h('div', { className: 'ta-notice-action' }, action) : null)
      }

      function Card({ title, description, badge, children, className }) {
        const hasHead = Boolean(title || description || badge)
        return h('section', { className: `ta-card${className ? ` ${className}` : ''}` },
          hasHead
            ? h('header', { className: 'ta-card-head' },
                h('div', { className: 'ta-card-head-main' },
                  title ? h('h3', { className: 'ta-card-title' }, title) : null,
                  description ? h('p', { className: 'ta-card-desc' }, description) : null),
                h('div', { className: 'ta-card-head-side' }, badge || null))
            : null,
          h('div', { className: 'ta-card-body' }, children))
      }

      function Field({ label, hint, children }) {
        return h('label', { className: 'ta-field' },
          h('span', { className: 'ta-label' }, label),
          children,
          hint ? h('span', { className: 'ta-hint' }, hint) : null)
      }

      function Toggle({ label, hint, checked, disabled, onChange }) {
        return h('div', { className: 'ta-toggle-row' },
          h('div', { className: 'ta-toggle-copy' },
            h('span', { className: 'ta-toggle-label' }, label),
            hint ? h('span', { className: 'ta-hint' }, hint) : null),
          h('button', {
            type: 'button',
            role: 'switch',
            'aria-checked': Boolean(checked),
            'aria-label': label,
            disabled,
            className: `ta-toggle${checked ? ' is-on' : ''}`,
            onClick: () => onChange(!checked),
          }, h('span', { className: 'ta-toggle-knob', 'aria-hidden': true })))
      }

      function Fact({ label, value }) {
        return h('div', { className: 'ta-fact' },
          h('dt', { className: 'ta-fact-label' }, label),
          h('dd', { className: 'ta-fact-value' }, value))
      }

      function PageHeader({ overline, title, description }) {
        return h('header', { className: 'ta-page-head' },
          overline ? h('span', { className: 'ta-overline' }, overline) : null,
          h('h2', { className: 'ta-h1' }, title),
          description ? h('p', { className: 'ta-desc' }, description) : null)
      }

      function SegmentedTabs({ items, value, onChange, label }) {
        return h('div', { className: 'ta-tabs', role: 'tablist', 'aria-label': label },
          items.map(item => h('button', {
            key: item.value,
            type: 'button',
            role: 'tab',
            id: item.id,
            'aria-selected': item.value === value,
            'aria-controls': item.panelId,
            className: `ta-tab${item.value === value ? ' is-active' : ''}`,
            onClick: () => onChange(item.value),
          }, item.label)))
      }

      function Panel({ id, labelledBy, active, children }) {
        return h('div', {
          id,
          role: 'tabpanel',
          'aria-labelledby': labelledBy,
          className: 'ta-panel',
          hidden: !active,
        }, children)
      }

      function LoadPlaceholder({ overline, title, description, state, onRetry }) {
        const unavailable = state && state.phase === 'unavailable'
        const loading = !state || state.phase === 'loading'
        return h('div', { className: 'ta-page' },
          h(PageHeader, { overline, title, description }),
          h(Card, null,
            loading
              ? h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取 TA 的状态…')
              : h(Notice, {
                  tone: unavailable ? 'warn' : 'error',
                  title: unavailable ? '设置接口不可用' : '状态读取失败',
                  action: h(ActionButton, { onClick: onRetry }, '重试'),
                }, unavailable
                  ? '暂时无法读取设置数据。请确认 dsh-ta 设置服务已挂载，然后重试。'
                  : `${(state && state.error) || '网络异常'}。请检查网络或 Host 服务后重试。`)))
      }

      function LockIcon({ size = 14 }) {
        return h('svg', {
          'aria-hidden': true,
          focusable: 'false',
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          style: { display: 'block', flex: 'none' },
        },
        h('path', {
          d: 'M5.6 7.4V5.65a2.4 2.4 0 0 1 4.8 0V7.4',
          vectorEffect: 'non-scaling-stroke',
        }),
        h('rect', {
          x: 3.8,
          y: 7.4,
          width: 8.4,
          height: 6.3,
          rx: 1.6,
          vectorEffect: 'non-scaling-stroke',
        }),
        h('circle', { cx: 8, cy: 10.2, r: 0.85, fill: 'currentColor', stroke: 'none' }))
      }

      // ===== 6. 配置页 =====

      // --- 配置页 · 长期记忆（ReMe） ---

      function RemeCard({ reme, config, refreshConnections, alive }) {
        const [testing, setTesting] = React.useState(false)
        const testingRef = React.useRef(false)
        const draft = config.draft
        const endpoint = draft ? String(draft.remeEndpoint == null ? '' : draft.remeEndpoint) : ''
        const baselineEndpoint = config.baseline ? String(config.baseline.remeEndpoint == null ? '' : config.baseline.remeEndpoint) : ''
        const dirty = Boolean(draft) && endpoint.trim() !== baselineEndpoint
        const ready = config.phase === 'ready' && Boolean(draft)
        const disabled = config.saving

        async function testConnection() {
          if (testingRef.current) return
          testingRef.current = true
          setTesting(true)
          try {
            await refreshConnections()
          } finally {
            testingRef.current = false
            if (alive.current) setTesting(false)
          }
        }

        async function saveEndpoint() {
          if (config.saving || !ready) return
          const value = endpoint.trim()
          if (value && !isHttpUrl(value)) {
            config.showError('ReMe 地址必须是 http(s) URL，例如 http://127.0.0.1:2333；留空表示不使用长期记忆。')
            return
          }
          const target = { ...(config.draft || {}), remeEndpoint: value }
          const saved = await config.save({ fields: ['remeEndpoint'], target, successMessage: 'ReMe 地址已保存。' })
          if (saved) await refreshConnections()
        }

        return h(Card, {
          title: '长期记忆 · ReMe',
          description: 'ReMe 是独立的长期记忆服务；TA 的家只保存本地文件。',
          badge: h(Badge, { tone: remeTone(reme) }, describeRemeShort(reme)),
        },
        h('p', { className: 'ta-text' },
          reme && reme.state === 'connected'
            ? 'ReMe 已连接：TA 会从现在开始把对话写入长期记忆。'
            : '不接 ReMe 也能正常聊天，但 TA 不会长期记住以前的事。接入后从接入时开始捕获，不会自动回填旧对话。'),
        config.phase === 'loading'
          ? h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取 ReMe 地址…')
          : null,
        ready
          ? h(Field, { label: 'ReMe 地址', hint: '示例 http://127.0.0.1:2333；留空表示不接入长期记忆。' },
              h('input', {
                className: 'ta-input',
                type: 'url',
                value: endpoint,
                placeholder: 'http://127.0.0.1:2333',
                disabled,
                onChange: event => config.update('remeEndpoint', event.target.value),
                onKeyDown: event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void saveEndpoint()
                  }
                },
              }))
          : null,
        ready
          ? h('div', { className: 'ta-actions' },
              h(ActionButton, {
                variant: 'primary',
                disabled: !dirty || disabled,
                busy: disabled,
                onClick: saveEndpoint,
              }, disabled ? '保存中…' : '保存地址'),
              h(ActionButton, { disabled: testing || disabled, busy: testing, onClick: testConnection }, testing ? '检测中…' : '测试连接'),
              dirty ? h('span', { className: 'ta-muted' }, '地址有未保存修改') : null)
          : null,
        h('dl', { className: 'ta-facts' },
          h(Fact, { label: '当前地址', value: (reme && reme.endpoint) || (ready && endpoint) || '未配置' }),
          h(Fact, { label: '检测结果', value: describeRemeDetail(reme) })),
        reme && reme.message ? h('p', { className: 'ta-hint' }, reme.message) : null,
        h('div', { className: 'ta-callout' },
          h('strong', null, '重置长期记忆'),
          h('p', { className: 'ta-hint' },
            '设置页不提供清空按钮，也不会删除 ReMe 数据。要重置记忆，请在你自己的 ReMe 部署里操作：停止 ReMe 服务 → 备份或删除 workspace → 重启 ReMe。远程部署请到对应服务器操作。')))
      }

      // --- 配置页 · IM 连接 ---

      function ImCard({ status, im, config, integrationsState, refreshConnections, alive }) {
        const [testing, setTesting] = React.useState(false)
        const testingRef = React.useRef(false)
        const accounts = im && Array.isArray(im.accounts) ? im.accounts : []
        const home = status && status.home
        const bindings = Number(im && im.dmBindings) || accounts.filter(account => account && account.bound === true).length
        const mode = im && im.mode === 'reduced' ? 'reduced' : 'owner'
        const imWarning = im && typeof im.warning === 'string' && im.warning
          ? im.warning
          : bindings > 1
            ? '检测到多个 IM 私聊绑定；已自动降级为 reduced（IM 不注入对自己的理解、最近记着的事和对对方的认识）'
            : ''
        const ready = Boolean(config) && config.phase === 'ready' && Boolean(config.draft)
        const [optimisticOwnerOnly, setOptimisticOwnerOnly] = React.useState(null)
        const savedOwnerOnly = config && config.draft ? config.draft.imOwnerOnly !== false : true
        const ownerOnly = optimisticOwnerOnly == null ? savedOwnerOnly : optimisticOwnerOnly
        const saving = Boolean(config && config.saving)

        async function testConnection() {
          if (testingRef.current) return
          testingRef.current = true
          setTesting(true)
          try {
            await refreshConnections()
          } finally {
            testingRef.current = false
            if (alive.current) setTesting(false)
          }
        }

        async function changeOwnerOnly(next) {
          if (!ready || !config || saving) return
          const target = { ...(config.draft || {}), imOwnerOnly: next }
          setOptimisticOwnerOnly(next)
          try {
            await config.save({
              fields: ['imOwnerOnly'],
              target,
              successMessage: next
                ? '已切换为 owner：IM 会话按本人注入完整人设。'
                : '已切换为 reduced：IM 只注入人格，不注入其余记忆。',
            })
          } finally {
            if (alive.current) setOptimisticOwnerOnly(null)
          }
        }

        return h(Card, {
          title: 'IM 连接',
          description: '在飞书等 IM 里找到 TA；设置页只做只读检测，不会修改 IM Connect 的配置。',
          badge: h(Badge, { tone: imTone(im) }, describeImConnectionShort(im)),
        },
        h('p', { className: 'ta-text' }, imGuidance(im)),
        h('dl', { className: 'ta-facts' },
          h(Fact, { label: '私聊绑定', value: `${bindings} 个` }),
          h(Fact, { label: '注入模式', value: describeImMode(mode) })),
        imWarning ? h(Notice, { tone: 'warn' }, imWarning) : null,
        mode === 'reduced'
          ? h(Notice, { tone: 'warn' },
              '当前是 reduced 模式：IM 只注入人格，不注入其余记忆。')
          : null,
        h(Toggle, {
          label: '把 IM 里的对方视为本人（owner）',
          hint: ready
            ? '关闭后进入 reduced：IM 只注入人格，不注入对自己的理解、最近记着的事和对对方的认识；多人共用一个账号时建议关闭。'
            : '配置读取后可以修改。',
          checked: ownerOnly,
          disabled: !ready || saving,
          onChange: value => { void changeOwnerOnly(value) },
        }),
        saving ? h('p', { className: 'ta-muted', role: 'status' }, '正在保存 IM 注入设置…') : null,
        h('div', { className: 'ta-callout' },
          h('strong', null, '新建账号时这样填'),
          h('p', { className: 'ta-hint' },
            '在 IM Connect 新建一个会话：工作目录（cwd）= 这个 TA 的家，代理预设（agentPreset）= ta，只允许私聊。设置页不会修改 IM Connect 的配置，旧会话也不会被追溯成 TA。'),
          home ? h('p', { className: 'ta-hint' }, `当前 TA 的家：${home}`) : null),
        accounts.length > 0
          ? h('ul', { className: 'ta-accounts' },
              accounts.map((account, index) => h('li', {
                key: (account && account.id) || index,
                className: 'ta-account',
              },
              h('div', { className: 'ta-account-head' },
                h('strong', null, (account && account.name) || '未命名账号'),
                account && account.platform ? h('span', { className: 'ta-muted' }, account.platform) : null,
                h('span', { className: account && account.compatible ? 'ta-ok-text' : 'ta-warn-text' },
                  account && account.compatible ? '兼容' : '不兼容')),
              account && !account.compatible
                ? h('ul', { className: 'ta-reasons' },
                    imAccountReasons(account, home).map((reason, reasonIndex) => h('li', { key: reasonIndex }, reason)))
                : null,
              account && account.cwd ? h('p', { className: 'ta-hint' }, `工作目录：${account.cwd}`) : null)))
          : h('p', { className: 'ta-hint' },
              im && im.state === 'plugin-inactive'
                ? '检测到旧配置；启用 IM Connect 插件后才会生效，配置不会被删除。'
                : im && (im.state === 'not-configured' || im.configured === false)
                  ? '还没有配置 IM Connect。'
                  : '还没有可用的 IM 会话。'),
        integrationsState && integrationsState.error
          ? h('p', { className: 'ta-hint' }, `上次检测失败：${integrationsState.error}`)
          : null,
        h('div', { className: 'ta-actions' },
          h(ActionButton, { disabled: testing, busy: testing, onClick: testConnection }, testing ? '检测中…' : '重新检测')))
      }

      // --- 高级页 · 回顾 ---

      function ReviewCard({ status, config, call, alive, onRefreshStatus }) {
        const maintenance = status && status.maintenance && typeof status.maintenance === 'object'
          ? status.maintenance
          : null
        const homeReady = Boolean(status && status.initialized)
        const enabled = Boolean(maintenance && maintenance.enabled)
        const [starting, setStarting] = React.useState(false)
        const [tracking, setTracking] = React.useState(false)
        const [scopeOpen, setScopeOpen] = React.useState(false)
        const [selected, setSelected] = React.useState([])
        const [notice, setNotice] = React.useState('')
        const [error, setError] = React.useState('')
        const startingRef = React.useRef(false)
        const watching = Boolean(maintenance && maintenance.running) || tracking
        const busy = Boolean(config && config.saving)
        const lastRun = maintenance && maintenance.lastRun && typeof maintenance.lastRun === 'object'
          ? maintenance.lastRun
          : null
        const lastRunCost = lastRun && lastRun.usage && lastRun.usage.costCny != null
          ? lastRun.usage.costCny
          : null
        const lastRunScope = lastRun && lastRun.kind === 'manual-targets'
          && Array.isArray(lastRun.targets) && lastRun.targets.length > 0
          ? `手动：${lastRun.targets.map(value => REVIEW_SCOPE_OPTIONS.find(item => item.value === value)?.label || value).join('、')}`
          : null
        const lastRunText = lastRun
          ? [
              lastRun.runDate || '未知日期',
              lastRunScope,
              maintenanceRunLabel(lastRun.status),
              lastRunCost != null ? formatMoney(lastRunCost) : '',
              lastRun.model ? String(lastRun.model) : '',
            ].filter(Boolean).join(' · ')
          : '还没有运行记录'
        const lastPromptRevision = lastRun && typeof lastRun.promptRevision === 'string'
          ? lastRun.promptRevision
          : ''
        const lastPromptOverrides = lastRun && Array.isArray(lastRun.promptOverrides)
          ? lastRun.promptOverrides.length
          : 0
        const lastFailedStage = lastRun && Array.isArray(lastRun.stages)
          ? lastRun.stages.find(stage => stage && stage.status === 'failed')
          : null
        const selectedLabels = selected
          .map(value => REVIEW_SCOPE_OPTIONS.find(item => item.value === value)?.label || value)
          .join('、')
        const disabled = watching || starting || busy || !maintenance || !homeReady

        async function runNow() {
          if (startingRef.current || watching || busy || !call) return
          startingRef.current = true
          setStarting(true)
          setError('')
          setNotice('')
          try {
            const body = selected.length > 0 ? { targets: selected } : {}
            const result = await call('/maintenance/run', {
              method: 'POST',
              body,
            })
            if (!alive.current) return
            const scope = selected.length > 0
              ? `：${selected.map(value => REVIEW_SCOPE_OPTIONS.find(item => item.value === value)?.label || value).join('、')}`
              : ''
            setNotice(`已开始回顾${scope}${result && result.runId ? `（${result.runId}）` : ''}；完成后会自动刷新状态。`)
            setTracking(true)
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) setError(errorMessage(cause))
          } finally {
            startingRef.current = false
            if (alive.current) setStarting(false)
          }
        }

        React.useEffect(() => {
          if (!tracking || !alive.current) return undefined
          let cancelled = false
          const timer = setInterval(async () => {
            try {
              const latest = await call('/runs/latest')
              const state = latest && latest.state && typeof latest.state === 'object' ? latest.state : null
              const running = state && typeof state.running === 'boolean'
                ? state.running
                : Boolean(latest && latest.run && !latest.run.finishedAt)
              if (running || cancelled) return
              setTracking(false)
              setNotice('回顾已结束。')
              if (typeof onRefreshStatus === 'function') await onRefreshStatus()
            } catch {
              if (!cancelled) {
                setTracking(false)
                setError('读取回顾进度失败；稍后刷新状态查看结果。')
              }
            }
          }, 2000)
          return () => {
            cancelled = true
            clearInterval(timer)
          }
        }, [tracking, call, alive, onRefreshStatus])

        return h(Card, {
          title: '回顾',
          description: '最近运行与手动补跑；自动设置在高级页。',
          badge: h(Badge, { tone: watching ? 'business' : enabled ? 'success' : 'idle' },
            watching ? '运行中' : enabled ? '已开启' : '已关闭'),
        },
        !homeReady
          ? h(Notice, { tone: 'info' }, '先创建 TA 的家，才能开始回顾。')
          : null,
        !maintenance
          ? h(Notice, { tone: 'warn' }, '暂时无法读取回顾状态，请稍后刷新。')
          : h('dl', { className: 'ta-facts' },
              h(Fact, { label: '上次成功', value: maintenance.lastSuccessDate || '还没有成功记录' }),
              h(Fact, { label: '上次运行', value: lastRunText }),
              lastPromptRevision
                ? h(Fact, {
                    label: '提示词版本',
                    value: `${formatRevision(lastPromptRevision)}${lastPromptOverrides > 0 ? ` · 自定义 ${lastPromptOverrides} 项` : ' · 默认'}`,
                  })
                : null,
              lastFailedStage
                ? h(Fact, {
                    label: '失败阶段',
                    value: `${lastFailedStage.stage || '未知'}：${lastFailedStage.error || '未知错误'}`,
                  })
                : null,
              h(Fact, {
                label: '每周整理',
                value: maintenance.weekly && maintenance.weekly.lastSuccessAnchor
                  ? `最近 ${maintenance.weekly.lastSuccessAnchor} 已完成`
                  : '还没整理过',
              }),
              h(Fact, {
                label: '上次尝试',
                value: maintenance.lastAttemptAt ? formatDateTime(maintenance.lastAttemptAt) : '无',
              }),
              h(Fact, {
                label: '下次重试',
                value: maintenance.nextRetryAt ? formatDateTime(maintenance.nextRetryAt) : '无',
              }),
              h(Fact, { label: '连续失败', value: `${Number(maintenance.consecutiveFailures) || 0} 次` })),
        h('div', { className: 'ta-action-block' },
          h('h4', { className: 'ta-subtitle' }, '立即回顾'),
          h('p', { className: 'ta-hint' }, '现在补跑一次，不用等每日时间。默认是完整日常回顾；也可以只更新某一部分。'),
          h('div', { className: 'ta-actions' },
            h(ActionButton, {
              variant: 'ghost',
              disabled,
              'aria-expanded': scopeOpen,
              onClick: () => setScopeOpen(value => !value),
            }, scopeOpen ? '收起范围' : '自定义范围'),
            h(ActionButton, {
              variant: 'primary',
              busy: starting || watching,
              disabled,
              onClick: runNow,
            }, watching ? '回顾中…' : starting ? '正在启动…' : selected.length > 0 ? '更新选中项' : '立即回顾')),
          scopeOpen
            ? h('div', { className: 'ta-scope' },
                REVIEW_SCOPE_OPTIONS.map(item => h('label', {
                  key: item.value,
                  className: 'ta-check',
                },
                h('input', {
                  type: 'checkbox',
                  checked: selected.includes(item.value),
                  disabled,
                  onChange: () => setSelected(prev => prev.includes(item.value)
                    ? prev.filter(value => value !== item.value)
                    : [...prev, item.value]),
                }),
                h('span', { className: 'ta-check-copy' },
                  h('span', { className: 'ta-check-title' }, item.label),
                  h('span', { className: 'ta-check-hint' }, item.hint)))),
                h('p', { className: 'ta-hint' }, selected.length > 0
                  ? '只更新选中项；不勾选则执行完整日常回顾。'
                  : '勾选后只跑选中项；不勾选则执行完整日常回顾。'))
            : null,
          selected.length > 0
            ? h('p', { className: 'ta-hint' }, `只更新：${selectedLabels}。这次不会算作当天完整回顾完成。`)
            : null,
          notice ? h(Notice, { tone: 'success' }, notice) : null,
          error ? h(Notice, { tone: 'error' }, error) : null))
      }

      function ReviewSettingsCard({ status, config }) {
        const draft = config.draft
        const ready = config.phase === 'ready' && Boolean(draft)
        const saving = Boolean(config.saving)
        const maintenance = status && status.maintenance && typeof status.maintenance === 'object'
          ? status.maintenance
          : null
        const enabled = Boolean(maintenance && maintenance.enabled)
        const homeReady = Boolean(status && status.initialized)
        const dirty = Boolean(draft && config.baseline) && MAINTENANCE_CONFIG_FIELDS.some(name =>
          JSON.stringify(draft[name]) !== JSON.stringify(config.baseline[name]))

        async function saveMaintenance() {
          if (!ready || saving) return
          const time = String(draft.maintenanceTime == null ? '' : draft.maintenanceTime)
          if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
            config.showError(`回顾时间格式应为 HH:MM，当前是 ${time || '空'}。`)
            return
          }
          if (!MAINTENANCE_EFFORTS.some(item => item.value === draft.maintenanceReasoningEffort)) {
            config.showError('回顾推理强度必须是 off、low、high 或 max。')
            return
          }
          const attempts = Number(draft.maintenanceMaxAttempts)
          if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5) {
            config.showError('每天最多尝试次数必须是 1–5 的整数。')
            return
          }
          const retryMinutes = Number(draft.maintenanceRetryMinutes)
          if (!Number.isInteger(retryMinutes) || retryMinutes < 1 || retryMinutes > 240) {
            config.showError('失败后重试间隔必须是 1–240 分钟的整数。')
            return
          }
          await config.save({
            fields: MAINTENANCE_CONFIG_FIELDS,
            successMessage: '回顾设置已保存。',
          })
        }

        return h(Card, {
          title: '回顾设置',
          description: '到点自动整理当天对话与记录；周日额外整理对自己的理解与对对方的认识。',
          badge: h(Badge, {
            tone: enabled ? 'success' : 'idle',
          }, enabled ? '已开启' : '已关闭'),
        },
        !homeReady
          ? h(Notice, { tone: 'info' }, '先创建 TA 的家；创建后这里才能保存并生效。')
          : null,
        !maintenance
          ? h(Notice, { tone: 'warn' }, '暂时无法读取回顾状态，请稍后刷新。')
          : null,
        ready
          ? h(React.Fragment, null,
              h(Toggle, {
                label: '启用回顾',
                hint: '关闭后不再自动回顾，也不会更新日记与记忆文件。',
                checked: Boolean(draft.maintenanceEnabled),
                disabled: saving || !homeReady,
                onChange: value => config.update('maintenanceEnabled', value),
              }),
              h(Field, { label: '回顾时间', hint: '24 小时制。到点由 DSH Schedule 在后台触发，完成后临时会话自动消失。' },
                h('input', {
                  className: 'ta-input ta-input--number',
                  value: draft.maintenanceTime == null ? '' : draft.maintenanceTime,
                  placeholder: '23:00',
                  disabled: saving || !homeReady,
                  onChange: event => config.update('maintenanceTime', event.target.value),
                })),
              h(Field, { label: '推理强度', hint: 'off 关闭推理；high / max 更慢但更细致。' },
                h('select', {
                  className: 'ta-input',
                  value: String(draft.maintenanceReasoningEffort == null ? 'low' : draft.maintenanceReasoningEffort),
                  disabled: saving || !homeReady,
                  onChange: event => config.update('maintenanceReasoningEffort', event.target.value),
                }, MAINTENANCE_EFFORTS.map(item => h('option', {
                  key: item.value,
                  value: item.value,
                }, item.label)))),
              h(Field, { label: '每天最多尝试次数', hint: '1–5；失败后按重试间隔继续。' },
                h('input', {
                  className: 'ta-input ta-input--number',
                  type: 'number', min: 1, max: 5,
                  value: draft.maintenanceMaxAttempts == null ? '' : draft.maintenanceMaxAttempts,
                  disabled: saving || !homeReady,
                  onChange: event => config.update('maintenanceMaxAttempts', Number(event.target.value)),
                })),
              h(Field, { label: '失败后重试间隔（分钟）', hint: '1–240。' },
                h('input', {
                  className: 'ta-input ta-input--number',
                  type: 'number', min: 1, max: 240,
                  value: draft.maintenanceRetryMinutes == null ? '' : draft.maintenanceRetryMinutes,
                  disabled: saving || !homeReady,
                  onChange: event => config.update('maintenanceRetryMinutes', Number(event.target.value)),
                })),
              h('div', { className: 'ta-actions' },
                h(ActionButton, {
                  variant: 'primary',
                  disabled: saving || !dirty || !homeReady,
                  busy: saving,
                  onClick: saveMaintenance,
                }, saving ? '保存中…' : '保存回顾设置'),
                dirty ? h('span', { className: 'ta-muted ta-actions-end' }, '有未保存修改') : null))
          : h('p', { className: 'ta-muted', role: 'status' },
              config.phase === 'loading' ? '正在读取回顾设置…' : '配置服务不可用，暂时不能修改回顾设置。'))
      }

      // --- 配置页 · TA 的家（折叠：初始化 / 转生） ---

      function HomeInitPanel({ call, alive, blocked, onBusyChange, onDone }) {
        const [homePath, setHomePath] = React.useState('')
        const [creating, setCreating] = React.useState(false)
        const [error, setError] = React.useState('')
        const [adoptPending, setAdoptPending] = React.useState('')
        const creatingRef = React.useRef(false)

        async function createHome(confirmAdopt) {
          if (creatingRef.current || blocked) return
          const path = String(homePath || '').trim()
          if (!path) {
            setError('请填写 TA 家的路径')
            return
          }
          creatingRef.current = true
          setCreating(true)
          setError('')
          if (typeof onBusyChange === 'function') onBusyChange(true)
          try {
            const body = { path }
            if (confirmAdopt) body.confirmAdopt = true
            const result = await call('/home/init', { method: 'POST', body, timeoutMs: 30000 })
            if (!alive.current) return
            setAdoptPending('')
            if (typeof onDone === 'function') onDone(result)
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) {
              if (cause && cause.code === 'ADOPT_CONFIRM_REQUIRED') {
                setAdoptPending(path)
                setError('')
              } else {
                setError(errorMessage(cause))
              }
            }
          } finally {
            creatingRef.current = false
            if (alive.current) setCreating(false)
            if (typeof onBusyChange === 'function') onBusyChange(false)
          }
        }

        return h('div', { className: 'ta-lifecycle' },
          h('h4', { className: 'ta-subtitle' }, '创建 TA 的家'),
          h('p', { className: 'ta-text' },
            '第一次创建会写入初始模板和目录；已有文件不会被覆盖。创建后路径锁定，之后只能通过转生更换。'),
          h(Field, {
            label: '家的位置',
            hint: `例如 ${EXAMPLE_HOME_PATH}。可以输入绝对路径或 ~ 开头的路径。`,
          },
          h('input', {
            className: 'ta-input',
            value: homePath,
            placeholder: EXAMPLE_HOME_PATH,
            disabled: creating || blocked,
            onChange: event => {
              setHomePath(event.target.value)
              setError('')
              setAdoptPending('')
            },
          })),
          h('div', { className: 'ta-actions' },
            h(ActionButton, {
              variant: 'primary',
              busy: creating,
              disabled: blocked,
              onClick: () => createHome(false),
            }, creating ? '正在创建…' : '创建 TA 的家')),
          adoptPending
            ? h(Notice, {
                tone: 'warn',
                action: h(ActionButton, {
                  variant: 'primary',
                  busy: creating,
                  onClick: () => createHome(true),
                }, creating ? '接管中…' : '确认接管'),
              }, '这个目录里已经有内容。继续只会补写 .ta-home、缺失的模板和目录，不会覆盖已有文件；确认后才创建。')
            : null,
          error ? h(Notice, { tone: 'error' }, error) : null)
      }

      function ReincarnatePanel({ status, call, alive, blocked, personaDirty, onBusyChange, onDone }) {
        const [newHome, setNewHome] = React.useState('')
        const [reincarnateWord, setReincarnateWord] = React.useState('')
        const [deleteOldHome, setDeleteOldHome] = React.useState(false)
        const [deleteWord, setDeleteWord] = React.useState('')
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')
        const busyRef = React.useRef(false)

        const lifecycleBusy = Boolean(status && status.lifecycle === 'reincarnating')
        const disabled = busy || lifecycleBusy || blocked
        const deleteReady = !deleteOldHome || deleteWord.trim() === '删除旧家'
        const canSubmit = String(newHome).trim().length > 0
          && reincarnateWord.trim() === '转生'
          && deleteReady
          && !disabled
          && !personaDirty

        async function run() {
          if (busyRef.current || disabled) return
          if (personaDirty) {
            setError('人设有未保存的修改：请先在「人设」页保存或撤销，再转生。')
            return
          }
          if (!String(newHome).trim()) {
            setError('请填写新家的路径')
            return
          }
          if (reincarnateWord.trim() !== '转生') {
            setError('请输入“转生”两个字确认')
            return
          }
          if (deleteOldHome && deleteWord.trim() !== '删除旧家') {
            setError('要删除旧家，请输入“删除旧家”确认')
            return
          }
          busyRef.current = true
          setBusy(true)
          setError('')
          if (typeof onBusyChange === 'function') onBusyChange(true)
          try {
            const body = { newHome: String(newHome).trim(), confirm: '转生', deleteOldHome }
            if (deleteOldHome) body.deleteConfirm = '删除旧家'
            const result = await call('/lifecycle/reincarnate', {
              method: 'POST',
              body,
              timeoutMs: 120000,
            })
            if (!alive.current) return
            busyRef.current = false
            setBusy(false)
            if (typeof onDone === 'function') onDone(result)
          } catch (cause) {
            if (alive.current) {
              if (!(cause && cause.cancelled)) setError(errorMessage(cause))
              busyRef.current = false
              setBusy(false)
            }
          } finally {
            if (typeof onBusyChange === 'function') onBusyChange(false)
          }
        }

        return h('div', { className: 'ta-lifecycle' },
          h('h4', { className: 'ta-subtitle' }, '转生到新家'),
          h('p', { className: 'ta-text' },
            '转生会换一个全新的空家；ReMe 长期记忆保留，旧 DSH 会话和旧 IM 聊天记录不受影响。'),
          h('p', { className: 'ta-hint' },
            '旧家的人设、日记、笔记、表情包和待发送记忆默认保留；勾选后才会随转生一起删除。'),
          busy || lifecycleBusy
            ? h(Notice, { tone: 'info' },
                deleteOldHome
                  ? '正在创建新家、切换运行期并删除旧家；请保持页面打开。'
                  : '正在创建新家并切换运行期；旧家会保留。')
            : null,
          personaDirty
            ? h(Notice, { tone: 'warn' }, '人设有未保存的修改。请先在「人设」页保存或撤销，再转生。')
            : null,
          h(Field, {
            label: '新家的路径',
            hint: '必须是空目录或尚不存在的路径；不能是旧家，也不能在旧家内部。',
          },
          h('input', {
            className: 'ta-input',
            value: newHome,
            placeholder: '~/TA-2',
            disabled,
            onChange: event => {
              setNewHome(event.target.value)
              setError('')
            },
          })),
          h('label', { className: 'ta-check' },
            h('input', {
              type: 'checkbox',
              checked: deleteOldHome,
              disabled,
              onChange: event => {
                setDeleteOldHome(event.target.checked)
                setDeleteWord('')
                setError('')
              },
            }),
            h('span', { className: 'ta-check-copy' },
              h('span', { className: 'ta-check-title' }, '同时删除旧家（本地档案）'),
              h('span', { className: 'ta-check-hint' },
                '会删除旧家的人设、日记、笔记、认识、出门记录、本地表情包、待发送记忆和插件状态。不可恢复，默认不勾选。'))),
          deleteOldHome
            ? h('div', { className: 'ta-danger-box' },
                h(Notice, { tone: 'warn' },
                  `删除旧家：${(status && status.home) || '（未知路径）'}。ReMe 长期记忆、旧 DSH 会话和旧 IM 聊天记录不会删除。`),
                h(Field, { label: '输入“删除旧家”确认' },
                  h('input', {
                    className: 'ta-input',
                    value: deleteWord,
                    placeholder: '删除旧家',
                    disabled,
                    onChange: event => {
                      setDeleteWord(event.target.value)
                      setError('')
                    },
                  })))
            : null,
          h(Field, { label: '输入“转生”确认' },
            h('input', {
              className: 'ta-input',
              value: reincarnateWord,
              placeholder: '转生',
              disabled,
              onChange: event => {
                setReincarnateWord(event.target.value)
                setError('')
              },
            })),
          h('div', { className: 'ta-actions' },
            h(ActionButton, {
              variant: 'primary',
              disabled: !canSubmit,
              busy,
              onClick: run,
            }, busy ? '正在转生…' : '转生到新家')),
          error ? h(Notice, { tone: 'error' }, error) : null)
      }

      function HomeCard({ status, call, alive, refreshAll, blocked, personaDirty, onBusyChange }) {
        const [open, setOpen] = React.useState(false)
        const [warnings, setWarnings] = React.useState([])
        const [notice, setNotice] = React.useState('')
        const initialized = Boolean(status && status.initialized)
        const hasHome = Boolean(status && (status.existing || status.initialized))
        const homePath = (status && status.home) || ''

        function handleDone(kind, result) {
          setOpen(false)
          const nextWarnings = result && Array.isArray(result.warnings) ? result.warnings.slice() : []
          if (kind === 'init') {
            if (result && result.adopted) nextWarnings.push('接管了已有目录；已有文件没有被覆盖')
            if (result && result.repairedMarker) nextWarnings.push('修复了损坏的 .ta-home 标记，旧文件已改名保留')
          }
          setWarnings(nextWarnings)
          setNotice(kind === 'init'
            ? 'TA 的家已创建，可以从侧栏「去找Ta」进入；人设可以稍后在「人设」页继续完善。'
            : result && result.oldHomeDeleted
              ? '转生完成。新家已就绪，旧家已删除；ReMe 长期记忆保留。'
              : '转生完成。新家已就绪，旧家保留；ReMe 长期记忆保留。')
          refreshAll()
        }

        return h(Card, {
          title: 'TA 的家 · 本地档案',
          description: '人格、日记和文件都保存在这里。路径一旦创建就锁定，转生可以丢弃短期记忆与人格，长期记忆在 ReMe，不会改变。',
          badge: h(Badge, { tone: initialized ? 'success' : 'idle' },
            initialized ? '已初始化' : hasHome ? '待填写人设' : '未初始化'),
        },
        h('button', {
          type: 'button',
          className: 'ta-fold-head',
          'aria-expanded': open,
          onClick: () => setOpen(value => !value),
        },
        h('span', { className: 'ta-fold-icon', 'aria-hidden': true }, h(LockIcon, { size: 14 })),
        h('span', { className: 'ta-fold-path' }, homePath || '尚未配置'),
        h('span', { className: 'ta-muted' }, hasHome ? '已初始化' : '未初始化'),
        h('span', { className: 'ta-fold-action' }, open ? '收起' : '展开'),
        h('span', { className: 'ta-fold-chevron', 'aria-hidden': true }, open ? '▴' : '▾')),
        open
          ? h('div', { className: 'ta-fold-body' },
              !hasHome
                ? h(HomeInitPanel, {
                    call,
                    alive,
                    blocked,
                    onBusyChange,
                    onDone: result => handleDone('init', result),
                  })
                : null,
              hasHome && !initialized
                ? h(Notice, { tone: 'info' },
                    'TA 的家已经创建，可以去侧栏「去找Ta」；SOUL 还是空的，可以稍后在「人设」页填写，对自己的理解和对对方的认识会由回顾逐步整理。')
                : null,
              initialized
                ? h(ReincarnatePanel, {
                    status,
                    call,
                    alive,
                    blocked,
                    personaDirty,
                    onBusyChange,
                    onDone: result => handleDone('reincarnate', result),
                  })
                : null)
          : null,
        warnings.length > 0
          ? h(Notice, { tone: 'warn' }, `请留意：${warnings.join('；')}`)
          : null,
        notice ? h(Notice, { tone: 'success' }, notice) : null)
      }

      // --- 配置页 · 页面组装 ---

      function ConfigPage({
        status, statusState, integrations, integrationsState,
        call, alive, refreshAll, refreshConnections,
        config, blocked, personaDirty, onBusyChange, onRetryStatus,
      }) {
        if (!status) {
          return h(LoadPlaceholder, {
            overline: 'CONFIG',
            title: '配置',
            description: 'TA 的本地档案、长期记忆和 IM 连接。',
            state: statusState,
            onRetry: onRetryStatus,
          })
        }
        const reme = (integrations && integrations.reme) || status.reme || null
        const im = (integrations && integrations.im) || status.im || null
        return h('div', { className: 'ta-page' },
          h(PageHeader, {
            overline: 'CONFIG',
            title: '配置',
            description: '本地档案保存 TA 的人格和文件，长期记忆保存在 ReMe；渠道沟通安装 @michengai/dsh-im-connect 插件。ReMe 和 IM 都可以稍后再接。',
          }),
          config.phase === 'unavailable'
            ? h(Notice, {
                tone: 'warn',
                action: h(ActionButton, { onClick: config.reload }, '重新读取'),
              }, config.message || '配置服务不可用，暂时不能修改配置。')
            : null,
          config.error ? h(Notice, { tone: 'error' }, config.error) : null,
          config.message
            ? h(Notice, { tone: config.message.indexOf('已保存') !== -1 ? 'success' : 'info' }, config.message)
            : null,
          h(HomeCard, {
            status,
            call,
            alive,
            refreshAll,
            blocked,
            personaDirty,
            onBusyChange,
          }),
          h('div', { className: 'ta-grid ta-grid--2' },
            h(RemeCard, { reme, config, refreshConnections, alive }),
            h(ImCard, { status, im, config, integrationsState, refreshConnections, alive })))
      }

      // ===== 7. 人设页 =====

      function SoulEditor({
        status, resource, reload, call, alive, blocked, onDirtyChange, onSaved,
      }) {
        const data = resource.data
        const version = resource.version || 0
        const [draft, setDraft] = React.useState('')
        const [baseline, setBaseline] = React.useState({ content: '', revision: '' })
        const [hydrated, setHydrated] = React.useState(false)
        const [expanded, setExpanded] = React.useState(false)
        const [previewOpen, setPreviewOpen] = React.useState(false)
        const [expressionPreviewOpen, setExpressionPreviewOpen] = React.useState(false)
        const [saving, setSaving] = React.useState(false)
        const [saveError, setSaveError] = React.useState('')
        const [conflict, setConflict] = React.useState(false)
        const [notice, setNotice] = React.useState('')
        const [warnings, setWarnings] = React.useState([])
        const savingRef = React.useRef(false)
        const syncedRef = React.useRef(-1)
        const forceReloadRef = React.useRef(false)
        const autoExpandedRef = React.useRef(false)
        const textareaRef = React.useRef(null)
        const draftRef = React.useRef('')
        const baselineRef = React.useRef({ content: '', revision: '' })
        draftRef.current = draft
        baselineRef.current = baseline

        const hasHome = Boolean(status && (status.existing || status.initialized))
        const budget = Number(data && data.budget) || DEFAULT_PERSONA_BUDGETS.soul
        const maxChars = Number(data && data.maxChars) || PERSONA_MAX_CHARS
        const dirty = Boolean(data) && hydrated && draft !== baseline.content
        const loading = !data && resource.phase === 'loading'
        const failed = !data && (resource.phase === 'error' || resource.phase === 'unavailable')
        const disabled = !hasHome || !data || saving || !hydrated || blocked
        const overBudget = draft.length > budget
        const overMax = draft.length > maxChars
        const expressionSections = data && data.expression && Array.isArray(data.expression.sections)
          ? data.expression.sections
          : []
        const missingExpression = hydrated
          ? expressionSections.filter(section => !draft.includes(section.heading))
          : []

        React.useEffect(() => {
          if (typeof onDirtyChange === 'function') onDirtyChange('soul', dirty)
        }, [dirty, onDirtyChange])

        // 第一次读到 SOUL 时：有内容默认折叠，空文件默认展开方便填写。
        React.useEffect(() => {
          if (!data || autoExpandedRef.current) return
          autoExpandedRef.current = true
          if (!String(data.soul ?? '').trim()) setExpanded(true)
        }, [data])

        React.useEffect(() => {
          if (!expanded || !hydrated) return
          textareaRef.current?.focus?.()
        }, [expanded, hydrated])

        React.useEffect(() => {
          if (!data) return
          if (syncedRef.current === version) return
          const dirtyNow = hydrated && draftRef.current !== baselineRef.current.content
          if (dirtyNow && !forceReloadRef.current) {
            // 外部刷新时不要覆盖用户正在编辑的草稿。
            syncedRef.current = version
            return
          }
          const content = typeof data.soul === 'string' ? data.soul : ''
          setDraft(content)
          setBaseline({ content, revision: String(data.revision || '') })
          setHydrated(true)
          setPreviewOpen(false)
          setSaveError('')
          setConflict(false)
          setNotice('')
          setWarnings(Array.isArray(data.warnings) ? data.warnings.slice() : [])
          syncedRef.current = version
          forceReloadRef.current = false
        }, [data, version, hydrated])

        function update(value) {
          if (savingRef.current) return
          setDraft(value)
          setPreviewOpen(false)
          setSaveError('')
          setConflict(false)
          setNotice('')
          setWarnings([])
        }

        function reloadSoul() {
          if (savingRef.current) return
          forceReloadRef.current = true
          setSaveError('')
          setConflict(false)
          setPreviewOpen(false)
          setNotice('')
          setWarnings([])
          void reload()
        }

        function resetDraft() {
          if (savingRef.current) return
          setDraft(baseline.content)
          setPreviewOpen(false)
          setSaveError('')
          setConflict(false)
          setNotice('')
          setWarnings([])
        }

        function appendExpressionSections() {
          if (disabled || missingExpression.length === 0) return
          const block = missingExpression
            .map(section => `${section.heading}\n${section.text}`)
            .join('\n\n')
          const base = String(draft || '').replace(/\s+$/, '')
          update(base ? `${base}\n\n${block}` : block)
          setExpressionPreviewOpen(false)
          setExpanded(true)
          setNotice('已追加到草稿；点「保存 SOUL.md」后才会生效。')
        }

        async function save() {
          if (!hasHome || !data || savingRef.current || blocked) return
          if (overMax) {
            setSaveError(`SOUL.md 最多 ${maxChars} 字（当前 ${draft.length} 字），保存会被拒绝。`)
            return
          }
          const submittedContent = draft
          const submittedRevision = baseline.revision
          savingRef.current = true
          setSaving(true)
          setSaveError('')
          setConflict(false)
          setNotice('')
          setWarnings([])
          try {
            const saved = await call('/persona', {
              method: 'PUT',
              body: { field: 'soul', content: submittedContent, revision: submittedRevision },
            })
            if (!alive.current) return
            const nextRevision = saved && typeof saved.revision === 'string' && saved.revision
              ? saved.revision
              : submittedRevision
            setBaseline({ content: submittedContent, revision: nextRevision })
            const savedWarnings = saved && Array.isArray(saved.warnings) ? saved.warnings : []
            setWarnings(savedWarnings)
            setPreviewOpen(false)
            setNotice(savedWarnings.length > 0
              ? '已保存；请留意预算提示。'
              : '已保存。之后开始的会话会使用更新后的内容。')
            if (typeof onSaved === 'function') onSaved('soul')
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            if ((cause && cause.status === 409) || (cause && cause.code === 'PERSONA_CONFLICT')) {
              setConflict(true)
            } else {
              setSaveError(errorMessage(cause))
            }
          } finally {
            savingRef.current = false
            if (alive.current) setSaving(false)
          }
        }

        const placeholder = !hasHome
          ? '先创建 TA 的家'
          : loading
            ? '正在读取 SOUL…'
            : !hydrated
              ? '正在载入 SOUL…'
              : failed
                ? 'SOUL 读取失败，重新加载后编辑'
                : ''
        const summary = loading
          ? '正在读取…'
          : failed
            ? '读取失败，展开后重新加载'
            : !data
              ? '尚未读取'
              : `${draft.length} / ${budget} 字 · ${
                saving ? '保存中…'
                  : overMax ? '超过硬上限'
                    : overBudget ? '超出预算'
                      : dirty ? '有未保存修改'
                        : '已保存'}`
        const toggleExpanded = () => {
          autoExpandedRef.current = true
          setExpanded(value => !value)
        }

        return h(Card, {
          title: 'SOUL.md · TA 是谁',
          description: 'SOUL.md：TA 的人格底色、在意的事和说话方式。设置页只编辑 SOUL；对对方的认识会由回顾逐步整理。',
          badge: h('span', { className: 'ta-file-badge' }, 'SOUL.md'),
        },
        !hasHome ? h(Notice, { tone: 'info' }, '先创建 TA 的家，之后才能编辑 SOUL。') : null,
        data && resource.error
          ? h(Notice, {
              tone: 'warn',
              action: h(ActionButton, { onClick: reloadSoul }, '重新加载'),
            }, `SOUL 刷新失败：${resource.error}（显示的是上次读取的内容）`)
          : null,
        failed
          ? h(Notice, {
              tone: resource.phase === 'unavailable' ? 'warn' : 'error',
              action: h(ActionButton, { onClick: reloadSoul }, '重新加载'),
            }, `${resource.phase === 'unavailable' ? '人设接口不可用' : 'SOUL 读取失败'}：${resource.error || '请重试。'}`)
          : null,
        loading
          ? h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取…')
          : null,
        missingExpression.length > 0
          ? h(Notice, {
              tone: 'info',
              action: h('div', { className: 'ta-actions' },
                h(ActionButton, {
                  onClick: () => setExpressionPreviewOpen(value => !value),
                }, expressionPreviewOpen ? '收起预览' : '预览'),
                h(ActionButton, {
                  variant: 'primary',
                  disabled: disabled || !hydrated,
                  onClick: appendExpressionSections,
                }, '补充到草稿')),
            }, 'SOUL 里还没有「即时消息 / 表情」表达章节。可把默认章节追加到草稿；不会自动改写，保存后才生效。')
          : null,
        missingExpression.length > 0 && expressionPreviewOpen
          ? h('pre', { className: 'ta-preview' },
              missingExpression.map(section => `${section.heading}\n${section.text}`).join('\n\n'))
          : null,
        h('button', {
          type: 'button',
          className: 'ta-fold-head ta-soul-fold',
          'aria-expanded': expanded,
          'aria-controls': 'ta-soul-editor',
          onClick: toggleExpanded,
        },
        h('span', { className: 'ta-fold-path' }, summary),
        h('span', { className: 'ta-fold-action' }, expanded ? '收起' : '展开编辑'),
        h('span', { className: 'ta-fold-chevron', 'aria-hidden': true }, expanded ? '▴' : '▾')),
        expanded
          ? h('div', { className: 'ta-fold-body', id: 'ta-soul-editor' },
              h('textarea', {
                ref: textareaRef,
                className: 'ta-textarea ta-textarea--tall',
                rows: 12,
                value: draft,
                placeholder,
                disabled,
                'aria-label': 'SOUL.md（TA 是谁）',
                onChange: event => update(event.target.value),
              }),
              h('div', { className: 'ta-counter' },
                h('span', { className: overBudget ? 'ta-counter-warn' : 'ta-muted' }, `${draft.length} / ${budget} 字`),
                overBudget
                  ? h('span', { className: 'ta-counter-warn' },
                      `超出预算 ${draft.length - budget} 字，实际注入时只使用前 ${budget} 字；仍可保存`)
                  : null,
                !draft.length && data && hasHome
                  ? h('span', { className: 'ta-muted' }, '尚未填写（可选）')
                  : null,
                overMax
                  ? h('span', { className: 'ta-counter-error' }, `超过 ${maxChars} 字硬上限，无法保存`)
                  : null,
                dirty ? h('span', { className: 'ta-counter-warn' }, '有未保存修改') : null),
              h('div', { className: 'ta-actions' },
                h(ActionButton, {
                  variant: 'primary',
                  disabled: !dirty || disabled,
                  busy: saving,
                  onClick: save,
                }, saving ? '保存中…' : '保存 SOUL.md'),
                h(ActionButton, {
                  disabled: !data || saving,
                  onClick: () => setPreviewOpen(value => !value),
                }, previewOpen ? '收起预览' : '预览'),
                h(ActionButton, {
                  variant: 'ghost',
                  disabled: !dirty || saving,
                  onClick: resetDraft,
                }, '撤销修改'),
                h('span', { className: 'ta-muted ta-actions-end' },
                  saving ? '保存中…' : dirty ? '有未保存修改' : hydrated ? '已保存' : '')),
              previewOpen
                ? h('div', { className: 'ta-preview-box' },
                    h('h4', { className: 'ta-subtitle' }, '保存后实际注入内容'),
                    h('p', { className: 'ta-hint' }, `预算 ${budget} 字，硬上限 ${maxChars} 字；超出预算的部分不会注入。`),
                    h('pre', { className: 'ta-preview' }, buildSoulPreview(draft, budget)),
                    h('div', { className: 'ta-actions' },
                      h(ActionButton, {
                        variant: 'primary',
                        busy: saving,
                        disabled,
                        onClick: save,
                      }, saving ? '保存中…' : '保存 SOUL.md'),
                      h(ActionButton, { disabled: saving, onClick: () => setPreviewOpen(false) }, '返回修改')))
                : null)
          : null,
        blocked
          ? h(Notice, { tone: 'info' }, 'TA 正在转生中，SOUL 暂时不能保存；操作完成后会自动恢复。')
          : null,
        conflict
          ? h(Notice, {
              tone: 'error',
              action: h(ActionButton, { onClick: reloadSoul }, '重新加载'),
            }, '这个文件已被其他会话修改。请先重新加载，再保存；当前草稿已保留。')
          : null,
        saveError ? h(Notice, { tone: 'error' }, saveError) : null,
        warnings.length > 0
          ? h(Notice, { tone: 'warn' }, `预算提示：${warnings.join('；')}`)
          : null,
        notice ? h(Notice, { tone: 'success' }, notice) : null)
      }

      function AddressCard({
        resource, draft, baseline, saving, error, notice, blocked, onChange, onSave,
      }) {
        const dirty = String(draft || '') !== String(baseline || '')
        const disabled = saving || blocked
        return h(Card, {
          title: '称呼',
          description: 'TA 可以怎么称呼你；留空表示不在人设里注入称呼。',
          badge: h(Badge, { tone: resource.data ? 'success' : 'idle' }, resource.data ? '已读取' : '未读取'),
        },
        resource.error
          ? h(Notice, {
              tone: resource.phase === 'unavailable' ? 'warn' : 'error',
            }, resource.phase === 'unavailable'
              ? '称呼接口暂时不可用，请稍后重试。'
              : `读取称呼失败：${resource.error}`)
          : null,
        h(Field, { label: '称呼', hint: '单行，最多 40 字；留空表示不注入。' },
          h('input', {
            className: 'ta-input',
            value: draft,
            maxLength: ADDRESS_MAX_CHARS,
            placeholder: '例如：小林',
            disabled,
            onChange: event => onChange(event.target.value.replace(/[\r\n]+/g, '')),
          })),
        h('div', { className: 'ta-counter' },
          h('span', { className: 'ta-muted' }, `${String(draft || '').length} / ${ADDRESS_MAX_CHARS} 字`),
          String(draft || '').length === 0 ? h('span', { className: 'ta-muted' }, '空字符串表示不注入') : null,
          dirty ? h('span', { className: 'ta-counter-warn' }, '有未保存修改') : null),
        h('div', { className: 'ta-actions' },
          h(ActionButton, {
            variant: 'primary',
            disabled: disabled || !dirty,
            busy: saving,
            onClick: onSave,
          }, saving ? '保存中…' : '保存称呼'),
          h('span', { className: 'ta-muted ta-actions-end' }, dirty ? '有未保存修改' : '已保存')),
        error ? h(Notice, { tone: 'error' }, error) : null,
        notice ? h(Notice, { tone: 'success' }, notice) : null)
      }

      function SoulProposalsCard({ resource, pending, call, alive, blocked, onCleared }) {
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')
        const [notice, setNotice] = React.useState('')
        const data = resource.data
        const reported = Number(data && data.pending)
        const pendingCount = Number.isFinite(reported) && reported >= 0 ? reported : pending.length

        async function clearAll() {
          if (busy || blocked) return
          setBusy(true)
          setError('')
          setNotice('')
          try {
            const result = await call('/soul-proposals/clear', { method: 'POST', body: {} })
            if (!alive.current) return
            const cleared = Number(result && result.cleared) || 0
            setNotice(cleared > 0 ? `已清空 ${cleared} 条建议；SOUL 没有变化。` : '没有可清空的建议。')
            if (typeof onCleared === 'function') await onCleared()
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) setError(errorMessage(cause))
          } finally {
            if (alive.current) setBusy(false)
          }
        }

        return h(Card, {
          title: 'SOUL 修改建议',
          description: 'TA 在对话里通过 ta_soul_propose 记下建议；这里只读，不会写 SOUL。要改 SOUL，请到「人设」页手动编辑。',
          badge: h(Badge, { tone: pendingCount > 0 ? 'warn' : 'idle' }, pendingCount > 0 ? `${pendingCount} 条` : '只读'),
        },
        resource.error
          ? h(Notice, { tone: resource.phase === 'unavailable' ? 'warn' : 'error' },
              resource.phase === 'unavailable'
                ? 'SOUL 建议接口暂时不可用，请稍后重试。'
                : `读取 SOUL 建议失败：${resource.error}`)
          : null,
        resource.phase === 'loading' && !data
          ? h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取 SOUL 建议…')
          : null,
        pending.length > 0
          ? h('div', { className: 'ta-actions' },
              h(ActionButton, {
                disabled: busy || blocked,
                busy,
                onClick: clearAll,
              }, busy ? '正在清空…' : '清空建议'))
          : null,
        pending.length === 0
          ? h('p', { className: 'ta-muted' }, '暂时没有建议。TA 在对话里调用 ta_soul_propose 后，这里会出现。')
          : h('ul', { className: 'ta-accounts' },
              pending.map(proposal => h('li', {
                key: proposal.id,
                className: 'ta-account',
              },
              h('div', { className: 'ta-account-head' },
                h('strong', null, '建议'),
                proposal.createdAt ? h('span', { className: 'ta-muted' }, formatDateTime(proposal.createdAt)) : null),
              h('p', { className: 'ta-text' }, proposal.text || '（空建议）'),
              proposal.reason ? h('p', { className: 'ta-hint' }, `理由：${proposal.reason}`) : null))),
        error ? h(Notice, { tone: 'error' }, error) : null,
        notice ? h(Notice, { tone: 'success' }, notice) : null)
      }

      function PersonaPage({
        status, statusState, resource, reload, call, alive, blocked, onDirtyChange, onSaved, onRetryStatus,
      }) {
        const [addressResource] = useResource('/settings/address', call, alive)
        const [addressDraft, setAddressDraft] = React.useState('')
        const [addressBaseline, setAddressBaseline] = React.useState('')
        const [addressSaving, setAddressSaving] = React.useState(false)
        const [addressError, setAddressError] = React.useState('')
        const [addressNotice, setAddressNotice] = React.useState('')
        const addressSyncedRef = React.useRef(-1)
        const addressSavingRef = React.useRef(false)

        React.useEffect(() => {
          const data = addressResource.data
          if (!data || addressSyncedRef.current === addressResource.version) return
          const value = typeof data.addressAs === 'string' ? data.addressAs : ''
          setAddressDraft(value)
          setAddressBaseline(value)
          addressSyncedRef.current = addressResource.version
        }, [addressResource.data, addressResource.version])

        async function saveAddress() {
          if (addressSavingRef.current || blocked) return
          const value = trimAddress(addressDraft)
          addressSavingRef.current = true
          setAddressSaving(true)
          setAddressError('')
          setAddressNotice('')
          try {
            const saved = await call('/settings/address', {
              method: 'PUT',
              body: { addressAs: value },
            })
            if (!alive.current) return
            const next = saved && typeof saved.addressAs === 'string' ? saved.addressAs : value
            setAddressDraft(next)
            setAddressBaseline(next)
            setAddressNotice('称呼已保存。')
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) setAddressError(errorMessage(cause))
          } finally {
            addressSavingRef.current = false
            if (alive.current) setAddressSaving(false)
          }
        }

        if (!status) {
          return h(LoadPlaceholder, {
            overline: 'PERSONA',
            title: '人设',
            description: 'SOUL 与称呼。',
            state: statusState,
            onRetry: onRetryStatus,
          })
        }
        return h('div', { className: 'ta-page' },
          h(PageHeader, {
            overline: 'PERSONA',
            title: '人设',
            description: 'SOUL 由你编辑；称呼单独保存。回顾会逐步整理对自己的理解与对对方的认识。',
          }),
          h(SoulEditor, {
            status,
            resource,
            reload,
            call,
            alive,
            blocked,
            onDirtyChange,
            onSaved,
          }),
          h(AddressCard, {
            resource: addressResource,
            draft: addressDraft,
            baseline: addressBaseline,
            saving: addressSaving,
            error: addressError,
            notice: addressNotice,
            blocked,
            onChange: value => {
              setAddressDraft(value)
              setAddressNotice('')
              setAddressError('')
            },
            onSave: saveAddress,
          }))
      }

      // ===== 8. 状态页 =====

      function UsageBar({ label, value, budget }) {
        const percent = budget > 0 ? Math.min(100, Math.round((value / budget) * 100)) : 0
        const over = value > budget
        return h('div', { className: 'ta-usage-bar' },
          h('div', { className: 'ta-usage-bar-head' },
            h('span', { className: 'ta-label' }, label),
            h('span', { className: over ? 'ta-counter-warn' : 'ta-muted' }, `${value} / ${budget} 字`)),
          h('div', {
            className: 'ta-bar',
            role: 'progressbar',
            'aria-label': `${label} 字数`,
            'aria-valuenow': value,
            'aria-valuemin': 0,
            'aria-valuemax': budget,
          }, h('div', {
            className: `ta-bar-fill${over ? ' is-over' : ''}`,
            style: { width: `${percent}%` },
          })),
          over ? h('span', { className: 'ta-counter-warn' }, '超出预算的部分不会注入') : null)
      }

      function CoreFileCard({ title, description, info, fallback }) {
        const record = info && typeof info === 'object' ? info : null
        const chars = Number(record && record.chars)
        const cap = Number(record && record.cap)
        const hasCounts = Number.isFinite(chars) && Number.isFinite(cap) && cap > 0
        const exists = Boolean(record && record.exists)
        return h(Card, {
          title,
          description,
          badge: h(Badge, { tone: exists ? 'success' : 'idle' }, exists ? '已有内容' : '空'),
        },
        record
          ? h(React.Fragment, null,
              hasCounts
                ? h(UsageBar, { label: '字数', value: chars, budget: cap })
                : h('p', { className: 'ta-muted' }, '字数未知'),
              h('dl', { className: 'ta-facts' },
                h(Fact, {
                  label: '状态',
                  value: record.truncated
                    ? '超过 cap，注入时会截断'
                    : exists
                      ? '正常注入'
                      : '空文件不注入',
                }),
                h(Fact, { label: '路径', value: record.path || title })))
          : h('p', { className: 'ta-muted' }, fallback || '暂时无法读取。'))
      }

      // --- 状态页 · 花销卡 ---

      function UsageCard() {
        const [report, setReport] = React.useState(null)
        const [error, setError] = React.useState('')
        const [reloadKey, setReloadKey] = React.useState(0)
        const [resetOpen, setResetOpen] = React.useState(false)
        const [resetting, setResetting] = React.useState(false)
        const [resetError, setResetError] = React.useState('')
        const [resetNotice, setResetNotice] = React.useState('')
        React.useEffect(() => {
          let alive = true
          const controller = new AbortController()
          const timeout = setTimeout(() => controller.abort(), 8000)
          setError('')
          fetch('/api/dsh-ta/usage', { cache: 'no-store', signal: controller.signal })
            .then(response => response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`)))
            .then(value => { if (alive) setReport(value) })
            .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : String(cause)) })
            .finally(() => clearTimeout(timeout))
          return () => {
            alive = false
            clearTimeout(timeout)
            controller.abort()
          }
        }, [reloadKey])

        async function clearUsage() {
          if (resetting) return
          setResetting(true)
          setResetError('')
          try {
            const response = await fetch('/api/dsh-ta/usage/reset', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ confirm: '清零' }),
            })
            let payload = null
            try { payload = await response.json() } catch { /* 非 JSON 错误按 HTTP 状态处理 */ }
            if (!response.ok || !payload || payload.ok !== true) {
              throw new Error(payload?.error?.message || `清零失败（HTTP ${response.status}）`)
            }
            const count = Number(payload.data && payload.data.records) || 0
            setResetOpen(false)
            setResetNotice(count > 0
              ? `已清零 ${count} 条记录。之后的对话会重新累计。`
              : '花销已经清零。之后的对话会重新累计。')
            setReport(null)
            setReloadKey(value => value + 1)
          } catch (cause) {
            setResetError(cause instanceof Error ? cause.message : String(cause))
          } finally {
            setResetting(false)
          }
        }

        if (error) {
          return h(Card, { title: '花销', description: 'DSH agent 估算；ReMe 自己的调用不在范围内。' },
            h(Notice, { tone: 'warn' }, `花销接口暂不可用：${error}`))
        }
        if (!report) {
          return h(Card, { title: '花销', description: 'DSH agent 估算；ReMe 自己的调用不在范围内。' },
            h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取花销…'))
        }
        const total = report.total || { tokens: {}, costCny: null }
        const noTurns = Number(total.turns) === 0
        const currency = report.currency === 'CNY' || report.currency == null ? '¥' : `${report.currency} `
        // 零记录显示 0；有记录但完全未定价时才是未知（—）。
        const money = value => value == null
          ? (noTurns ? `${currency}0.000` : '—')
          : `${currency}${Number(value).toFixed(3)}`
        const tokens = value => Number(value || 0).toLocaleString('zh-CN')
        const allTokens = (total.tokens.uncachedInput || 0)
          + (total.tokens.cacheRead || 0)
          + (total.tokens.cacheWrite || 0)
          + (total.tokens.output || 0)
        return h(Card, {
          title: '花销',
          description: 'DSH agent 估算；ReMe 自己的 LLM 调用、余额和充值不在统计范围内。',
        },
        h('div', { className: 'ta-usage-top' },
          h('span', { className: 'ta-usage-money' }, money(total.costCny)),
          h('span', { className: 'ta-usage-meta' },
            `${tokens(allTokens)} tokens · ${total.turns || 0} 轮${total.unpricedTurns ? ` · ${total.unpricedTurns} 轮未定价` : ''}`)),
        h('div', { className: 'ta-usage-links' },
          h('a', { href: '/api/dsh-ta/usage/export.csv', className: 'ta-link' }, '导出 CSV'),
          h('a', { href: '/api/dsh-ta/usage/export.json', className: 'ta-link' }, '导出 JSON'),
          h('button', {
            type: 'button',
            className: 'ta-link ta-link--danger',
            'aria-expanded': resetOpen,
            onClick: () => {
              setResetOpen(value => !value)
              setResetError('')
            },
          }, resetOpen ? '收起' : '清零')),
        resetOpen
          ? h('div', { className: 'ta-usage-reset' },
              h(Notice, { tone: 'warn' },
                '只删除本地花销记录（state/usage/*.jsonl），不会删除 ReMe 记忆、聊天记录或配置。清零后不可恢复。'),
              h('div', { className: 'ta-actions' },
                h(ActionButton, {
                  variant: 'danger',
                  busy: resetting,
                  onClick: clearUsage,
                }, resetting ? '正在清零…' : '确认清零'),
                h(ActionButton, {
                  disabled: resetting,
                  onClick: () => { setResetOpen(false); setResetError('') },
                }, '取消')),
              resetError ? h(Notice, { tone: 'error' }, resetError) : null)
          : null,
        resetNotice ? h(Notice, { tone: 'success' }, resetNotice) : null,
        h('div', { className: 'ta-usage-rows' },
          ...Object.entries(report.byCategory || {}).map(([name, value]) => h('div', {
            key: name,
            className: 'ta-usage-row',
          },
          h('span', null, name),
          h('span', null,
            `${money(value.costCny)} · ${tokens(Object.values(value.tokens || {}).reduce((a, b) => a + Number(b || 0), 0))} tok`)))))
      }

      function StatusPage({
        status, statusState, integrations, active, config, call, alive, blocked, onRetry, onRefresh,
      }) {
        const [proposalResource, reloadProposals] = useResource('/soul-proposals', call, alive)
        if (!status) {
          return h(LoadPlaceholder, {
            overline: 'STATUS',
            title: '状态',
            description: 'TA 的运行状态与回顾。',
            state: statusState,
            onRetry,
          })
        }
        const overall = overallStatus(status)
        const core = status.core && typeof status.core === 'object' ? status.core : {}
        const generated = status.generated || {}
        const maintenance = status.maintenance && typeof status.maintenance === 'object'
          ? status.maintenance
          : null
        const reme = (integrations && integrations.reme) || status.reme || null
        const im = (integrations && integrations.im) || status.im || null
        const diaryCount = Number(generated.diaryCount) || 0
        const hasHome = Boolean(status.existing || status.initialized)
        const soulInfo = core.soul || null
        const coreCards = [
          { key: 'soul', title: 'SOUL.md', description: 'TA 的人格底色。', info: soulInfo },
          { key: 'self', title: 'self/ME.md', description: 'TA 对自己的理解。', info: core.self },
          { key: 'recent', title: 'RECENT-MEMORY.md', description: 'TA 最近记着的事。', info: core.recent },
          { key: 'user', title: '认识/USER.md', description: 'TA 对对方逐步形成的认识。', info: core.user },
        ]
        const imBindings = im ? Number(im.dmBindings) || 0 : 0
        const imMode = im && im.mode === 'reduced' ? 'reduced' : 'owner'
        const hostImWarning = im && typeof im.warning === 'string' ? im.warning : ''
        const proposalData = proposalResource.data
        const proposalDataProposals = proposalData && Array.isArray(proposalData.proposals)
          ? proposalData.proposals.filter(item => item && item.status === 'pending')
          : []
        const imWarning = hostImWarning || (imBindings > 1
          ? '检测到多个 IM 私聊绑定；已自动降级为 reduced（IM 不注入对自己的理解、最近记着的事和对对方的认识）'
          : '')

        return h('div', { className: 'ta-page' },
          h(PageHeader, {
            overline: 'STATUS',
            title: '状态',
            description: '运行状态与回顾；手动回顾会写日记和记忆文件，人设建议只读，其余不改动。',
          }),
          h(UsageCard, null),
          h('div', { className: 'ta-status-hero' },
            h(Badge, { tone: overall.tone }, overall.label),
            h('span', { className: 'ta-muted' }, overall.hint)),
          h('div', { className: 'ta-grid ta-grid--2' },
            coreCards.map(item => h(CoreFileCard, {
              key: item.key,
              title: item.title,
              description: item.description,
              info: item.info,
              fallback: '暂时无法读取这个文件的状态。',
            }))),
          h(ReviewCard, {
            status,
            config,
            call,
            alive,
            onRefreshStatus: onRefresh,
          }),
          h(SoulProposalsCard, {
            resource: proposalResource,
            pending: proposalDataProposals,
            call,
            alive,
            blocked,
            onCleared: reloadProposals,
          }),
          h('div', { className: 'ta-grid ta-grid--2' },
            h(Card, { title: '连接', description: '长期记忆和 IM 是两条独立连接。' },
              h('div', { className: 'ta-connect-block' },
                h('strong', { className: 'ta-status-label' }, '长期记忆 ReMe'),
                h('div', { className: 'ta-status-line' },
                  h(Badge, { tone: remeTone(reme) }, describeRemeShort(reme)),
                  h('span', { className: 'ta-muted' }, (reme && reme.endpoint) || '地址未配置'))),
              h('div', { className: 'ta-connect-block' },
                h('strong', { className: 'ta-status-label' }, 'IM Connect'),
                h('div', { className: 'ta-status-line' },
                  h(Badge, { tone: imTone(im) }, describeImConnectionShort(im)),
                  h('span', { className: 'ta-muted' }, describeImSummary(im))),
                h('dl', { className: 'ta-facts' },
                  h(Fact, { label: 'IM 绑定', value: `${imBindings} 个 · ${imMode}` }),
                  h(Fact, { label: '注入模式', value: describeImMode(imMode) }))),
              imWarning ? h(Notice, { tone: 'warn' }, imWarning) : null,
              imMode === 'reduced'
                ? h(Notice, { tone: 'warn' }, '当前是 reduced 模式：IM 只注入人格，不注入其余记忆。')
                : null),
            h(Card, { title: '本地档案', description: 'TA 的人格、日记和本地文件。' },
              h('dl', { className: 'ta-facts' },
                h(Fact, {
                  label: '路径',
                  value: hasHome && status.home
                    ? h('span', { className: 'ta-status-path' },
                        h(LockIcon, { size: 12 }),
                        h('span', null, status.home))
                    : '尚未创建',
                }),
                h(Fact, {
                  label: '生命周期',
                  value: status.lifecycle === 'reincarnating'
                    ? '转生中'
                    : status.initialized ? '已初始化' : hasHome ? '待填写人设' : '未初始化',
                }),
                h(Fact, {
                  label: '可写',
                  value: status.writable === false ? '不可写' : status.writable === true ? '可写' : '未知',
                }),
                h(Fact, {
                  label: '标记',
                  value: status.homeMarked === false ? '缺少 .ta-home（会自动补写）' : '正常',
                }))),
            h(Card, { title: '日记', description: '回顾生成的日记，只读展示。' },
              h('dl', { className: 'ta-facts' },
                h(Fact, { label: '篇数', value: `${diaryCount} 篇` }),
                h(Fact, { label: '最新', value: generated.latestDiary || '尚无' })))))
      }

      // ===== 9. 高级页 =====

      // --- 高级页 · 回顾提示词 ---

      function promptPreview(entry, text) {
        const template = entry && typeof entry.previewTemplate === 'string' ? entry.previewTemplate : ''
        return template.split('{{editable}}').join(String(text ?? ''))
      }

      function ReviewPromptsCard({ call, alive, homeReady, onDirtyChange }) {
        const [state, setState] = React.useState({
          phase: 'loading',
          items: [],
          groups: [],
          maxChars: 20000,
          historyLimit: 20,
          homeReady: true,
          error: '',
        })
        const [expanded, setExpanded] = React.useState(false)
        const [openId, setOpenId] = React.useState('')
        const [draftId, setDraftId] = React.useState('')
        const [draft, setDraft] = React.useState('')
        const [notice, setNotice] = React.useState('')
        const [error, setError] = React.useState('')
        const [saving, setSaving] = React.useState(false)
        const [pendingId, setPendingId] = React.useState('')
        const [history, setHistory] = React.useState(null)
        const [showPreview, setShowPreview] = React.useState(false)
        const [confirmReset, setConfirmReset] = React.useState(false)

        const current = state.items.find(item => item.id === openId) || null
        const pending = state.items.find(item => item.id === pendingId) || null
        const draftItem = state.items.find(item => item.id === draftId) || null
        const dirty = Boolean(draftItem) && draft !== draftItem.text
        React.useEffect(() => {
          onDirtyChange?.(dirty)
          return () => onDirtyChange?.(false)
        }, [dirty, onDirtyChange])
        const canEdit = Boolean(homeReady) && state.homeReady === true && Boolean(current)
        const customized = state.items.some(item => item.isCustom)
        const badgeText = customized ? '已自定义' : '默认'

        const load = React.useCallback(async () => {
          setState(previous => ({
            ...previous,
            phase: previous.items.length > 0 ? 'ready' : 'loading',
            error: '',
          }))
          try {
            const data = await call('/prompts/review')
            if (!alive.current) return
            setState({
              phase: 'ready',
              items: Array.isArray(data && data.items) ? data.items : [],
              groups: Array.isArray(data && data.groups) ? data.groups : [],
              maxChars: Number(data && data.maxChars) > 0 ? Number(data.maxChars) : 20000,
              historyLimit: Number(data && data.historyLimit) > 0 ? Number(data.historyLimit) : 20,
              homeReady: !(data && data.homeReady === false),
              error: '',
            })
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            const staleHost = Boolean(cause && cause.status === 404)
            setState(previous => ({
              ...previous,
              phase: staleHost || (cause && cause.unavailable) ? 'unavailable' : 'error',
              error: staleHost
                ? '设置服务还没有加载回顾提示词接口；重启 DSH 后再打开这里。'
                : errorMessage(cause),
            }))
          }
        }, [call, alive])

        React.useEffect(() => {
          void load()
        }, [load])

        function resetEditorState() {
          setNotice('')
          setError('')
          setHistory(null)
          setShowPreview(false)
          setConfirmReset(false)
          setPendingId('')
        }

        function expand(item) {
          setOpenId(item.id)
          if (draftId !== item.id) {
            setDraftId(item.id)
            setDraft(item.text)
          }
          resetEditorState()
        }

        function choose(item) {
          if (item.id === openId) {
            setOpenId('')
            setPendingId('')
            return
          }
          if (dirty && draftId && draftId !== item.id) {
            setPendingId(item.id)
            return
          }
          expand(item)
        }

        async function save() {
          if (!current || !canEdit || saving) return
          const text = draft
          if (!text.trim()) {
            setError('提示词不能为空。')
            return
          }
          if (text.length > state.maxChars) {
            setError(`提示词最多 ${state.maxChars} 字，请压缩后再保存。`)
            return
          }
          setSaving(true)
          setError('')
          setNotice('')
          try {
            const saved = await call(`/prompts/review/${encodeURIComponent(current.id)}`, {
              method: 'PUT',
              body: { text, revision: current.revision },
            })
            if (!alive.current) return
            setState(previous => ({
              ...previous,
              items: previous.items.map(item => (item.id === saved.id ? saved : item)),
              homeReady: previous.homeReady,
            }))
            setDraft(saved.text)
            setDraftId(saved.id)
            setConfirmReset(false)
            setNotice('已保存；下一次回顾生效。')
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            if (cause && cause.status === 409) {
              setError('这个条目已被其他会话修改，已为你刷新；请重新编辑。')
              await load()
            } else {
              setError(errorMessage(cause))
            }
          } finally {
            if (alive.current) setSaving(false)
          }
        }

        async function restoreDefault() {
          if (!current || !current.isCustom || !canEdit || saving) return
          if (!confirmReset) {
            setConfirmReset(true)
            setError('')
            setNotice('')
            return
          }
          setSaving(true)
          setError('')
          try {
            const saved = await call(`/prompts/review/${encodeURIComponent(current.id)}`, {
              method: 'DELETE',
            })
            if (!alive.current) return
            setState(previous => ({
              ...previous,
              items: previous.items.map(item => (item.id === saved.id ? saved : item)),
            }))
            setDraft(saved.text)
            setDraftId(saved.id)
            setConfirmReset(false)
            setNotice('已恢复默认；下一次回顾生效。历史版本里仍可找回刚才的内容。')
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) setError(errorMessage(cause))
          } finally {
            if (alive.current) setSaving(false)
          }
        }

        async function loadHistory() {
          if (!current) return
          setHistory({ loading: true, items: [], error: '' })
          try {
            const data = await call(`/prompts/review/${encodeURIComponent(current.id)}/history`)
            if (!alive.current) return
            setHistory({
              loading: false,
              items: Array.isArray(data && data.items) ? data.items : [],
              error: '',
            })
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            setHistory({ loading: false, items: [], error: errorMessage(cause) })
          }
        }

        function applyHistory(record) {
          if (!current) return
          setDraft(record.text)
          setDraftId(current.id)
          setNotice('已把历史版本载入草稿；保存后才会生效。')
          setError('')
          setConfirmReset(false)
        }

        function editorFor(item) {
          const itemDirty = draftId === item.id && draft !== item.text
          return h('div', { className: 'ta-prompt-editor' },
            h('p', { className: 'ta-hint' }, item.description),
            h('textarea', {
              className: 'ta-textarea ta-textarea--tall',
              value: draft,
              disabled: saving || !canEdit,
              'aria-label': item.title,
              onChange: event => {
                setDraft(event.target.value)
                setNotice('')
                setError('')
                setConfirmReset(false)
              },
            }),
            h('div', { className: 'ta-counter' },
              h('span', {
                className: draft.length > item.maxChars ? 'ta-counter-error' : undefined,
              }, `${draft.length} / ${item.maxChars} 字`),
              h('span', null, itemDirty ? '有未保存修改' : '已保存'),
              item.updatedAt ? h('span', null, `更新于 ${formatDateTime(item.updatedAt)}`) : null),
            h('div', { className: 'ta-prompt-contract' },
              h('strong', null, '只读契约（不可编辑）'),
              h('pre', null, item.contract)),
            showPreview
              ? h('div', { className: 'ta-prompt-contract' },
                  h('strong', null, '预览拼装结果'),
                  h('pre', { className: 'ta-prompt-preview' }, promptPreview(item, draft)))
              : null,
            h('div', { className: 'ta-actions' },
              h(ActionButton, {
                variant: 'primary',
                busy: saving,
                disabled: saving || !canEdit || !itemDirty,
                onClick: save,
              }, saving ? '保存中…' : '保存'),
              item.isCustom
                ? h(ActionButton, {
                    variant: confirmReset ? 'danger' : 'secondary',
                    disabled: saving || !canEdit,
                    onClick: restoreDefault,
                  }, confirmReset ? '确认恢复默认' : '恢复默认')
                : null,
              h(ActionButton, { variant: 'ghost', disabled: saving, onClick: loadHistory }, '历史版本'),
              h(ActionButton, {
                variant: 'ghost',
                onClick: () => setShowPreview(value => !value),
              }, showPreview ? '收起预览' : '预览拼装结果'),
              itemDirty ? h('span', { className: 'ta-muted ta-actions-end' }, '未保存') : null),
            confirmReset
              ? h('p', { className: 'ta-hint' }, '恢复默认会删除这个条目的自定义覆盖；删除前的内容会留在历史版本里。')
              : null,
            notice ? h(Notice, { tone: 'success' }, notice) : null,
            error ? h(Notice, { tone: 'error' }, error) : null,
            history
              ? h('div', { className: 'ta-prompt-history' },
                  h('strong', { className: 'ta-subtitle' }, '历史版本'),
                  history.loading ? h('p', { className: 'ta-muted' }, '正在读取历史版本…') : null,
                  history.error ? h('p', { className: 'ta-error-text' }, history.error) : null,
                  !history.loading && !history.error && history.items.length === 0
                    ? h('p', { className: 'ta-hint' }, '还没有保存过历史版本。')
                    : null,
                  history.items.map((record, index) => h('div', {
                    key: `${record.revision || 'history'}-${index}`,
                    className: 'ta-prompt-history-item',
                  },
                  h('span', { className: 'ta-prompt-history-meta' },
                    `${record.savedAt ? formatDateTime(record.savedAt) : '时间未知'} · ${record.chars} 字 · ${formatRevision(record.revision) || '无版本号'}`),
                  h(ActionButton, {
                    variant: 'ghost',
                    disabled: saving || !canEdit,
                    onClick: () => applyHistory(record),
                  }, '载入草稿'))),
                  h('p', { className: 'ta-hint' }, `最多保留最近 ${state.historyLimit} 个版本。`))
              : null)
        }

        function body() {
          if (state.phase === 'loading') {
            return h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取回顾提示词…')
          }
          if (state.phase === 'unavailable' || state.phase === 'error') {
            return h(Notice, {
              tone: state.phase === 'unavailable' ? 'warn' : 'error',
              action: h(ActionButton, { onClick: () => { void load() } }, '重试'),
            }, state.error || '暂时无法读取回顾提示词。')
          }
          const groups = state.groups.length > 0
            ? state.groups
            : [{ id: 'system', title: '系统提示' }, { id: 'target', title: '目标规则' }]
          return h(React.Fragment, null,
            !homeReady
              ? h(Notice, { tone: 'info' }, '先创建 TA 的家，才能保存回顾提示词；现在只能查看默认内容。')
              : null,
            !state.homeReady
              ? h(Notice, { tone: 'info' }, 'TA 的家尚未初始化；覆盖文件现在不会生效。')
              : null,
            pending
              ? h(Notice, {
                  tone: 'warn',
                  action: h('div', { className: 'ta-actions' },
                    h(ActionButton, {
                      onClick: () => {
                        setPendingId('')
                        expand(pending)
                      },
                    }, '放弃修改并切换'),
                    h(ActionButton, {
                      variant: 'ghost',
                      onClick: () => setPendingId(''),
                    }, '留在这里')),
                }, `切换到「${pending.title}」会丢失「${draftItem ? draftItem.title : '当前条目'}」未保存的修改。`)
              : null,
            groups.map(group => {
              const items = state.items.filter(item => item.group === group.id)
              if (items.length === 0) return null
              return h('div', { key: group.id, className: 'ta-prompt-group' },
                h('h4', { className: 'ta-prompt-group-title' }, group.title),
                group.description ? h('p', { className: 'ta-prompt-group-desc' }, group.description) : null,
                items.map(item => h(React.Fragment, { key: item.id },
                  h('button', {
                    type: 'button',
                    className: `ta-prompt-row${openId === item.id ? ' is-open' : ''}`,
                    'aria-expanded': openId === item.id,
                    onClick: () => choose(item),
                  },
                  h('span', { className: 'ta-prompt-row-title' }, item.title),
                  h('span', {
                    className: `ta-prompt-state${item.isCustom ? ' is-custom' : ''}`,
                  }, item.isCustom ? '已修改' : '默认'),
                  h('span', { className: 'ta-prompt-chevron', 'aria-hidden': true }, openId === item.id ? '▴' : '▾')),
                  openId === item.id ? editorFor(item) : null)))
            }))
        }

        return h(Card, {
          title: '回顾提示词',
          description: '修改后从下一次回顾开始生效；JSON 输出、占位符与文件结构由程序固定。',
          badge: h(Badge, { tone: customized ? 'business' : 'idle' }, badgeText),
        },
        h('button', {
          type: 'button',
          className: 'ta-fold-head',
          'data-prompt-editor': 'review',
          'aria-expanded': expanded,
          onClick: () => setExpanded(value => !value),
        },
        h('span', { className: 'ta-fold-path' }, expanded
          ? '展开编辑：系统提示与目标规则'
          : '默认收起；展开后可编辑 12 个回顾提示词条目'),
        h('span', { className: 'ta-fold-action' }, expanded ? '收起' : '展开'),
        h('span', { className: 'ta-fold-chevron', 'aria-hidden': true }, expanded ? '▴' : '▾')),
        expanded ? h('div', { className: 'ta-fold-body' }, body()) : null)
      }

      // --- 高级页 · 出门探索 ---

      function OutingPromptsCard({ call, alive, homeReady, onDirtyChange }) {
        const [state, setState] = React.useState({
          phase: 'loading', items: [], groups: [], maxChars: 20000, historyLimit: 20, homeReady: true, error: '',
        })
        const [expanded, setExpanded] = React.useState(false)
        const [openId, setOpenId] = React.useState('')
        const [draftId, setDraftId] = React.useState('')
        const [draft, setDraft] = React.useState('')
        const [notice, setNotice] = React.useState('')
        const [error, setError] = React.useState('')
        const [saving, setSaving] = React.useState(false)
        const [pendingId, setPendingId] = React.useState('')
        const [history, setHistory] = React.useState(null)
        const [showPreview, setShowPreview] = React.useState(false)
        const [confirmReset, setConfirmReset] = React.useState(false)

        const current = state.items.find(item => item.id === openId) || null
        const pending = state.items.find(item => item.id === pendingId) || null
        const draftItem = state.items.find(item => item.id === draftId) || null
        const dirty = Boolean(draftItem) && draft !== draftItem.text
        React.useEffect(() => {
          onDirtyChange?.(dirty)
          return () => onDirtyChange?.(false)
        }, [dirty, onDirtyChange])
        const canEdit = Boolean(homeReady) && state.homeReady === true && Boolean(current)
        const customized = state.items.some(item => item.isCustom)

        const load = React.useCallback(async () => {
          try {
            const data = await call('/prompts/outing')
            if (!alive.current) return
            setState({
              phase: 'ready',
              items: Array.isArray(data && data.items) ? data.items : [],
              groups: Array.isArray(data && data.groups) ? data.groups : [],
              maxChars: Number(data && data.maxChars) > 0 ? Number(data.maxChars) : 20000,
              historyLimit: Number(data && data.historyLimit) > 0 ? Number(data && data.historyLimit) : 20,
              homeReady: !(data && data.homeReady === false),
              error: '',
            })
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            const staleHost = Boolean(cause && cause.status === 404)
            setState(previous => ({
              ...previous,
              phase: staleHost || (cause && cause.unavailable) ? 'unavailable' : 'error',
              error: staleHost
                ? '设置服务还没有加载出门提示词接口；重载 dsh-ta 或重启 DSH 后再打开这里。'
                : errorMessage(cause),
            }))
          }
        }, [call, alive])

        React.useEffect(() => { void load() }, [load])

        function resetEditorState() {
          setNotice('')
          setError('')
          setHistory(null)
          setShowPreview(false)
          setConfirmReset(false)
          setPendingId('')
        }

        function expand(item) {
          setOpenId(item.id)
          if (draftId !== item.id) {
            setDraftId(item.id)
            setDraft(item.text)
          }
          resetEditorState()
        }

        function choose(item) {
          if (item.id === openId) {
            setOpenId('')
            setPendingId('')
            return
          }
          if (dirty && draftId && draftId !== item.id) {
            setPendingId(item.id)
            return
          }
          expand(item)
        }

        async function save() {
          if (!current || !canEdit || saving) return
          const text = draft
          if (!text.trim()) { setError('提示词不能为空。'); return }
          if (text.length > state.maxChars) {
            setError(`提示词最多 ${state.maxChars} 字，请压缩后再保存。`)
            return
          }
          setSaving(true)
          setError('')
          setNotice('')
          try {
            const saved = await call(`/prompts/outing/${encodeURIComponent(current.id)}`, {
              method: 'PUT',
              body: { text, revision: current.revision },
            })
            if (!alive.current) return
            setState(previous => ({
              ...previous,
              items: previous.items.map(item => (item.id === saved.id ? saved : item)),
            }))
            setDraft(saved.text)
            setDraftId(saved.id)
            setConfirmReset(false)
            setNotice('已保存；下一次出门生效。')
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            if (cause && cause.status === 409) {
              setError('这个条目已被其他会话修改，已为你刷新；请重新编辑。')
              await load()
            } else {
              setError(errorMessage(cause))
            }
          } finally {
            if (alive.current) setSaving(false)
          }
        }

        async function restoreDefault() {
          if (!current || !current.isCustom || !canEdit || saving) return
          if (!confirmReset) { setConfirmReset(true); setError(''); setNotice(''); return }
          setSaving(true)
          setError('')
          try {
            const saved = await call(`/prompts/outing/${encodeURIComponent(current.id)}`, { method: 'DELETE' })
            if (!alive.current) return
            setState(previous => ({
              ...previous,
              items: previous.items.map(item => (item.id === saved.id ? saved : item)),
            }))
            setDraft(saved.text)
            setDraftId(saved.id)
            setConfirmReset(false)
            setNotice('已恢复默认；下一次出门生效。历史版本里仍可找回刚才的内容。')
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) setError(errorMessage(cause))
          } finally {
            if (alive.current) setSaving(false)
          }
        }

        async function loadHistory() {
          if (!current) return
          setHistory({ loading: true, items: [], error: '' })
          try {
            const data = await call(`/prompts/outing/${encodeURIComponent(current.id)}/history`)
            if (!alive.current) return
            setHistory({ loading: false, items: Array.isArray(data && data.items) ? data.items : [], error: '' })
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            setHistory({ loading: false, items: [], error: errorMessage(cause) })
          }
        }

        function applyHistory(record) {
          if (!current) return
          setDraft(record.text)
          setDraftId(current.id)
          setNotice('已把历史版本载入草稿；保存后才会生效。')
          setError('')
          setConfirmReset(false)
        }

        function previewFor(item, text) {
          const recordItem = state.items.find(entry => entry.id === 'record.guidance')
          const template = item.previewTemplate || ''
          if (!template) return `${text}\n\n${item.contract || ''}`
          return template
            .replaceAll('{{editable}}', text)
            .replaceAll('{{record}}', recordItem ? recordItem.text : '')
        }

        function editorFor(item) {
          const itemDirty = draftId === item.id && draft !== item.text
          return h('div', { className: 'ta-prompt-editor' },
            h('p', { className: 'ta-hint' }, item.description),
            h('textarea', {
              className: 'ta-textarea ta-textarea--tall',
              value: draft,
              disabled: saving || !canEdit,
              'aria-label': item.title,
              onChange: event => {
                setDraft(event.target.value)
                setNotice('')
                setError('')
                setConfirmReset(false)
              },
            }),
            h('div', { className: 'ta-counter' },
              h('span', {
                className: draft.length > item.maxChars ? 'ta-counter-error' : undefined,
              }, `${draft.length} / ${item.maxChars} 字`),
              h('span', null, itemDirty ? '有未保存修改' : '已保存'),
              item.updatedAt ? h('span', null, `更新于 ${formatDateTime(item.updatedAt)}`) : null),
            h('div', { className: 'ta-prompt-contract' },
              h('strong', null, '只读契约（不可编辑）'),
              h('pre', null, item.contract)),
            showPreview
              ? h('div', { className: 'ta-prompt-contract' },
                  h('strong', null, '预览拼装结果'),
                  h('pre', { className: 'ta-prompt-preview' }, previewFor(item, draft)))
              : null,
            h('div', { className: 'ta-actions' },
              h(ActionButton, {
                variant: 'primary',
                busy: saving,
                disabled: saving || !canEdit || !itemDirty,
                onClick: save,
              }, saving ? '保存中…' : '保存'),
              item.isCustom
                ? h(ActionButton, {
                    variant: confirmReset ? 'danger' : 'secondary',
                    disabled: saving || !canEdit,
                    onClick: restoreDefault,
                  }, confirmReset ? '确认恢复默认' : '恢复默认')
                : null,
              h(ActionButton, { variant: 'ghost', disabled: saving, onClick: loadHistory }, '历史版本'),
              h(ActionButton, {
                variant: 'ghost',
                onClick: () => setShowPreview(value => !value),
              }, showPreview ? '收起预览' : '预览拼装结果'),
              itemDirty ? h('span', { className: 'ta-muted ta-actions-end' }, '未保存') : null),
            confirmReset
              ? h('p', { className: 'ta-hint' }, '恢复默认会删除这个条目的自定义覆盖；删除前的内容会留在历史版本里。')
              : null,
            notice ? h(Notice, { tone: 'success' }, notice) : null,
            error ? h(Notice, { tone: 'error' }, error) : null,
            history
              ? h('div', { className: 'ta-prompt-history' },
                  h('strong', { className: 'ta-subtitle' }, '历史版本'),
                  history.loading ? h('p', { className: 'ta-muted' }, '正在读取历史版本…') : null,
                  history.error ? h('p', { className: 'ta-error-text' }, history.error) : null,
                  !history.loading && !history.error && history.items.length === 0
                    ? h('p', { className: 'ta-hint' }, '还没有保存过历史版本。')
                    : null,
                  history.items.map((record, index) => h('div', {
                    key: `${record.revision || 'history'}-${index}`,
                    className: 'ta-prompt-history-item',
                  },
                  h('span', { className: 'ta-prompt-history-meta' },
                    `${record.savedAt ? formatDateTime(record.savedAt) : '时间未知'} · ${record.chars} 字 · ${formatRevision(record.revision) || '无版本号'}`),
                  h(ActionButton, {
                    variant: 'ghost',
                    disabled: saving || !canEdit,
                    onClick: () => applyHistory(record),
                  }, '载入草稿'))),
                  h('p', { className: 'ta-hint' }, `最多保留最近 ${state.historyLimit} 个版本。`))
              : null)
        }

        function body() {
          if (state.phase === 'loading') {
            return h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取出门提示词…')
          }
          if (state.phase === 'unavailable' || state.phase === 'error') {
            return h(Notice, {
              tone: state.phase === 'unavailable' ? 'warn' : 'error',
              action: h(ActionButton, { onClick: () => { void load() } }, '重试'),
            }, state.error || '暂时无法读取出门提示词。')
          }
          const groups = state.groups.length > 0
            ? state.groups
            : [{ id: 'scene', title: '出门场景' }, { id: 'record', title: '记录写作' }]
          return h(React.Fragment, null,
            !homeReady || !state.homeReady
              ? h(Notice, { tone: 'info' }, '先创建 TA 的家，才能保存出门提示词；现在只能查看默认内容。')
              : null,
            pending
              ? h(Notice, {
                  tone: 'warn',
                  action: h('div', { className: 'ta-actions' },
                    h(ActionButton, {
                      onClick: () => { setPendingId(''); expand(pending) },
                    }, '放弃修改并切换'),
                    h(ActionButton, { variant: 'ghost', onClick: () => setPendingId('') }, '留在这里')),
                }, `切换到「${pending.title}」会丢失「${draftItem ? draftItem.title : '当前条目'}」未保存的修改。`)
              : null,
            groups.map(group => {
              const items = state.items.filter(item => item.group === group.id)
              if (items.length === 0) return null
              return h('div', { key: group.id, className: 'ta-prompt-group' },
                h('h4', { className: 'ta-prompt-group-title' }, group.title),
                group.description ? h('p', { className: 'ta-prompt-group-desc' }, group.description) : null,
                items.map(item => h(React.Fragment, { key: item.id },
                  h('button', {
                    type: 'button',
                    className: `ta-prompt-row${openId === item.id ? ' is-open' : ''}`,
                    'aria-expanded': openId === item.id,
                    onClick: () => choose(item),
                  },
                  h('span', { className: 'ta-prompt-row-title' }, item.title),
                  h('span', { className: `ta-prompt-state${item.isCustom ? ' is-custom' : ''}` },
                    item.isCustom ? '已修改' : '默认'),
                  h('span', { className: 'ta-prompt-chevron', 'aria-hidden': true }, openId === item.id ? '▴' : '▾')),
                  openId === item.id ? editorFor(item) : null)))
            }))
        }

        return h(Card, {
          title: '出门提示词',
          description: '修改后从下一次出门开始生效；工具调用与记录结构由程序固定。',
          badge: h(Badge, { tone: customized ? 'business' : 'idle' }, customized ? '已自定义' : '默认'),
        },
        h('button', {
          type: 'button',
          className: 'ta-fold-head',
          'data-prompt-editor': 'outing',
          'aria-expanded': expanded,
          onClick: () => setExpanded(value => !value),
        },
        h('span', { className: 'ta-fold-path' }, expanded
          ? '展开编辑：4 个场景 + 记录写作提示'
          : '默认收起；展开后可编辑出门场景与记录写作提示'),
        h('span', { className: 'ta-fold-action' }, expanded ? '收起' : '展开'),
        h('span', { className: 'ta-fold-chevron', 'aria-hidden': true }, expanded ? '▴' : '▾')),
        expanded ? h('div', { className: 'ta-fold-body' }, body()) : null)
      }

      function TaskCenterCard({ call, alive, homeReady, onDirtyChange }) {
        const MATERIAL_OPTIONS = [
          { id: 'chat', title: '聊天' },
          { id: 'outing', title: '出门' },
          { id: 'note', title: '笔记' },
          { id: 'diary', title: '日记' },
          { id: 'appraisal', title: '情绪' },
          { id: 'correction', title: '纠正' },
        ]
        const sectionRoleLabel = role => ({
          system: '系统',
          input: '输入',
          user: '情境',
          tools: '工具',
          contract: '契约',
        }[role] ?? '内容')
        const [list, setList] = React.useState({ phase: 'loading', data: null, error: '' })
        const [openId, setOpenId] = React.useState('')
        const [detail, setDetail] = React.useState({ phase: 'idle', data: null, error: '' })
        const [drafts, setDrafts] = React.useState({})
        const [preview, setPreview] = React.useState({ phase: 'idle', data: null, error: '', mode: '' })
        const [busy, setBusy] = React.useState('')
        const [message, setMessage] = React.useState('')
        const generation = React.useRef(0)
        const detailRef = React.useRef(0)
        const previewRef = React.useRef(0)

        const dirty = detail.phase === 'ready' && detail.data
          ? Object.entries(drafts).some(([key, draft]) => {
              const stage = detail.data.stages.find(item => item.materials?.key === key)
              return Boolean(stage) && JSON.stringify(draft) !== JSON.stringify(stage.materials.profile)
            })
          : false

        React.useEffect(() => {
          onDirtyChange?.(dirty)
          return () => onDirtyChange?.(false)
        }, [dirty, onDirtyChange])

        const loadList = React.useCallback(async () => {
          const token = ++generation.current
          try {
            const data = await call('/tasks', { timeoutMs: 15000 })
            if (alive.current && token === generation.current) {
              setList({ phase: 'ready', data, error: '' })
            }
          } catch (cause) {
            if (alive.current && token === generation.current) {
              setList({ phase: 'failed', data: null, error: errorMessage(cause) })
            }
          }
        }, [call, alive])

        React.useEffect(() => {
          void loadList()
        }, [loadList])

        async function loadDetail(id, { keepDrafts = false } = {}) {
          if (!id) return
          const token = ++detailRef.current
          previewRef.current += 1
          setDetail({ phase: 'loading', data: null, error: '' })
          setPreview({ phase: 'idle', data: null, error: '', mode: '' })
          try {
            const data = await call(`/tasks/${encodeURIComponent(id)}`, { timeoutMs: 15000 })
            const next = {}
            for (const stage of data.stages) {
              if (stage.materials) next[stage.materials.key] = { ...stage.materials.profile }
            }
            if (!alive.current || token !== detailRef.current) return
            if (!keepDrafts) setDrafts(next)
            setDetail({ phase: 'ready', data, error: '' })
          } catch (cause) {
            if (alive.current && token === detailRef.current) {
              setDetail({ phase: 'failed', data: null, error: errorMessage(cause) })
            }
          }
        }

        function toggleTask(task) {
          if (dirty && !window.confirm('当前任务有未保存的素材修改，切换后不会保留。继续？')) {
            return
          }
          if (openId === task.id) {
            detailRef.current += 1
            previewRef.current += 1
            setOpenId('')
            setDetail({ phase: 'idle', data: null, error: '' })
            setPreview({ phase: 'idle', data: null, error: '', mode: '' })
            return
          }
          setOpenId(task.id)
          setMessage('')
          void loadDetail(task.id)
        }

        function updateDraft(key, patch) {
          setDrafts(current => ({
            ...current,
            [key]: { ...(current[key] ?? {}), ...patch },
          }))
        }

        async function saveProfile(key) {
          if (!detail.data || busy) return
          setBusy(key)
          setMessage('')
          try {
            const saved = await call(`/tasks/profiles/${encodeURIComponent(key)}`, {
              method: 'PUT',
              body: { revision: detail.data.profileRevision, profile: drafts[key] },
              timeoutMs: 15000,
            })
            setDrafts(current => ({ ...current, [key]: { ...saved.profile } }))
            setDetail(current => {
              if (current.phase !== 'ready' || !current.data) return current
              const stages = current.data.stages.map(stage => stage.materials?.key === key
                ? {
                    ...stage,
                    materials: {
                      ...stage.materials,
                      isCustom: saved.isCustom,
                      profile: saved.profile,
                      default: saved.default,
                      revision: saved.revision,
                    },
                  }
                : stage)
              return {
                phase: 'ready',
                error: '',
                data: { ...current.data, profileRevision: saved.revision, stages },
              }
            })
            if (alive.current) setMessage('素材方案已保存，从下一次运行开始生效。')
          } catch (cause) {
            if (alive.current) {
              setMessage(errorMessage(cause))
              if (cause?.code === 'TASK_PROFILE_CONFLICT') {
                await loadDetail(openId, { keepDrafts: true })
                if (alive.current) setMessage('素材方案已被其他页面修改，已刷新版本；请确认后重新保存。')
              }
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        async function resetProfile(key) {
          if (!detail.data || busy) return
          setBusy(key)
          setMessage('')
          try {
            const reset = await call(`/tasks/profiles/${encodeURIComponent(key)}/reset`, {
              method: 'POST',
              body: { revision: detail.data.profileRevision },
              timeoutMs: 15000,
            })
            setDrafts(current => ({ ...current, [key]: { ...reset.profile } }))
            setDetail(current => {
              if (current.phase !== 'ready' || !current.data) return current
              const stages = current.data.stages.map(stage => stage.materials?.key === key
                ? {
                    ...stage,
                    materials: {
                      ...stage.materials,
                      isCustom: reset.isCustom,
                      profile: reset.profile,
                      default: reset.default,
                      revision: reset.revision,
                    },
                  }
                : stage)
              return {
                phase: 'ready',
                error: '',
                data: { ...current.data, profileRevision: reset.revision, stages },
              }
            })
            if (alive.current) setMessage('已恢复默认素材方案。')
          } catch (cause) {
            if (alive.current) {
              setMessage(errorMessage(cause))
              if (cause?.code === 'TASK_PROFILE_CONFLICT') {
                await loadDetail(openId, { keepDrafts: true })
                if (alive.current) setMessage('素材方案已被其他页面修改，已刷新版本；请确认后重新保存。')
              }
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        async function runPreview(mode) {
          if (!detail.data || busy) return
          const token = ++previewRef.current
          setBusy(`preview:${mode}`)
          setPreview({ phase: 'loading', data: null, error: '', mode })
          try {
            const data = await call(`/tasks/${encodeURIComponent(openId)}/preview`, {
              method: 'POST',
              body: { mode },
              timeoutMs: 30000,
            })
            if (alive.current && token === previewRef.current) {
              setPreview({ phase: 'ready', data, error: '', mode })
            }
          } catch (cause) {
            if (alive.current && token === previewRef.current) {
              setPreview({ phase: 'failed', data: null, error: errorMessage(cause), mode })
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        function goEdit(editor) {
          const target = editor === 'review-prompts'
            ? 'task-review-prompts'
            : (editor === 'outing-prompts' ? 'task-outing-prompts' : '')
          if (!target) {
            setMessage(editor === 'persona' ? '人格与称呼在“人格”里编辑。' : '这个来源由程序维护，只读。')
            return
          }
          const card = document.getElementById(target)
          const toggle = card?.querySelector('[data-prompt-editor]')
          if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click()
          card?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }

        function materialEditor(entry) {
          if (!entry) return null
          const key = entry.key
          const draft = drafts[key] ?? entry.profile
          const profile = draft
          const isOuting = key === 'outing'
          const title = entry.title && !isOuting ? `素材选择 · ${entry.title}` : '素材选择'
          const heading = h('div', { className: 'ta-task-section-head' },
            h('span', { className: 'ta-task-section-title' }, title),
            h('span', { className: `ta-prompt-state${entry.isCustom ? ' is-custom' : ''}` },
              entry.isCustom ? '已修改' : '默认'))
          const outgoingFields = h('div', { className: 'ta-task-fields' },
            h(Field, { label: '带入最近几次出门' },
              h('input', {
                type: 'number', min: 1, max: 10, value: profile.historyCount ?? 3,
                onChange: event => updateDraft(key, { historyCount: Number(event.target.value) }),
              })))
          const regularFields = h('div', { className: 'ta-task-fields' },
            h(Field, { label: '时间范围' },
              h('select', {
                value: profile.timeRange ?? 'day',
                onChange: event => updateDraft(key, { timeRange: event.target.value }),
              },
              h('option', { value: 'day' }, '当天'),
              h('option', { value: 'days7' }, '最近 7 天'),
              h('option', { value: 'all' }, '全部已收集（近 7 天）'))),
            h(Field, { label: '素材类型' },
              h('div', { className: 'ta-task-types' },
                MATERIAL_OPTIONS.map(option => h('label', { key: option.id, className: 'ta-task-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: Array.isArray(profile.types) && profile.types.includes(option.id),
                    onChange: event => {
                      const next = new Set(Array.isArray(profile.types) ? profile.types : [])
                      if (event.target.checked) next.add(option.id)
                      else next.delete(option.id)
                      updateDraft(key, { types: [...next] })
                    },
                  }),
                  option.title)))),
            h(Field, { label: '已消费素材' },
              h('label', { className: 'ta-task-check' },
                h('input', {
                  type: 'checkbox',
                  checked: profile.includeConsumed !== false,
                  onChange: event => updateDraft(key, { includeConsumed: event.target.checked }),
                }),
                '作为背景带入')),
            h(Field, { label: '字数上限' },
              h('input', {
                type: 'number', min: 1000, max: 12000, step: 500, value: profile.maxChars ?? 12000,
                onChange: event => updateDraft(key, { maxChars: Number(event.target.value) }),
              })))
          const actions = h('div', { className: 'ta-task-actions' },
            h('button', {
              type: 'button', className: 'ta-btn ta-btn--primary', disabled: Boolean(busy),
              onClick: () => { void saveProfile(key) },
            }, busy === key ? '保存中…' : '保存素材方案'),
            h('button', {
              type: 'button', className: 'ta-btn', disabled: Boolean(busy),
              onClick: () => { void resetProfile(key) },
            }, '恢复默认'))
          const defaultDetails = entry.default
            ? h('details', { className: 'ta-task-empty' },
                h('summary', null, '默认方案'),
                h('pre', { className: 'ta-task-pre' }, JSON.stringify(entry.default, null, 2)))
            : null
          return h('details', { className: 'ta-task-material', key: `material-${key}` },
            h('summary', { className: 'ta-task-material-summary' }, heading),
            entry.hint ? h('p', { className: 'ta-hint' }, entry.hint) : null,
            isOuting ? outgoingFields : regularFields,
            actions,
            h('p', { className: 'ta-hint' },
              '时间范围作用于本次运行已收集的素材（最多近 7 天）；笔记文件总是带入当前内容，工作区与网页由工具读取。'),
            defaultDetails)
        }

        function previewSection(item) {
          return h('details', { className: 'ta-task-preview-section', key: item.id },
            h('summary', null,
              h('span', null, item.title),
              h('span', { className: 'ta-task-role' }, sectionRoleLabel(item.role))),
            h('pre', { className: 'ta-task-pre' }, item.text))
        }

        function renderPreview(data) {
          return h('div', { className: 'ta-task-preview' },
            h('div', { className: 'ta-task-preview-meta' },
              h(Badge, { tone: data.mode === 'actual' ? 'business' : 'idle' },
                data.mode === 'actual' ? '当前数据' : '样例'),
              h('span', { className: 'ta-hint' }, `${data.stats?.chars ?? 0} 字`)),
            (data.warnings ?? []).map(warning => h('p', { className: 'ta-task-warning', key: warning }, warning)),
            h('div', { className: 'ta-task-sections' }, (data.sections ?? []).map(previewSection)),
            (data.stages ?? []).map(stage => h('div', { className: 'ta-task-stage', key: stage.id },
              h('div', { className: 'ta-task-stage-head' },
                h('span', { className: 'ta-task-stage-title' }, stage.title),
                h('span', { className: 'ta-hint' }, stage.kind === 'judgment-writing'
                  ? '判断 → 写作'
                  : (stage.optional === 'weekly' ? '每周整理' : (stage.optional ? '可选阶段' : '单阶段')))),
              (stage.sections ?? []).map(previewSection))))
        }

        function renderDetail() {
          if (detail.phase === 'loading') return h('div', { className: 'ta-task-loading' }, '正在读取任务…')
          if (detail.phase === 'failed') return h('div', { className: 'ta-task-loading' }, detail.error)
          if (detail.phase !== 'ready' || !detail.data) return null
          const data = detail.data
          const materialStages = []
          const seen = new Set()
          for (const stage of data.stages) {
            if (!stage.materials || seen.has(stage.materials.key)) continue
            seen.add(stage.materials.key)
            materialStages.push({ ...stage.materials, title: stage.title })
          }
          const promptRows = data.prompts.map(prompt => {
            const items = prompt.items.length > 0
              ? h('div', { className: 'ta-task-prompt-items' },
                  prompt.items.map(item => h('div', { className: 'ta-task-prompt-item', key: item.id },
                    h('span', { className: 'ta-task-prompt-name' }, item.title),
                    h('span', { className: 'ta-hint' },
                      ` ${item.chars ?? 0}/${item.maxChars ?? '?'} 字${item.exists === false ? ' · 空' : ''}`))))
              : null
            const edit = prompt.editable
              ? h('button', {
                  type: 'button', className: 'ta-btn ta-task-edit',
                  onClick: () => goEdit(prompt.editor),
                }, prompt.editor === 'persona' ? '去人格设置' : '去编辑')
              : null
            return h('details', { className: 'ta-task-prompt', key: prompt.id },
              h('summary', null,
                h('span', null, prompt.title),
                h('span', { className: `ta-prompt-state${prompt.editable ? ' is-custom' : ''}` },
                  prompt.editable ? '可编辑' : '只读')),
              items,
              edit)
          })
          const promptGroup = h('div', { className: 'ta-task-group' },
            h('div', { className: 'ta-task-section-head' },
              h('span', { className: 'ta-task-section-title' }, '提示词来源'),
              h('span', { className: 'ta-hint' }, '契约/工具/结构只读')),
            promptRows)
          const materials = materialStages.length > 0
            ? materialStages.map(entry => materialEditor(entry))
            : h('p', { className: 'ta-hint' }, data.materials.hint || '本任务不预注入素材。')
          const previewBar = h('div', { className: 'ta-task-preview-bar' },
            h('button', {
              type: 'button', className: 'ta-btn ta-btn--primary', disabled: Boolean(busy),
              onClick: () => { void runPreview('sample') },
            }, busy === 'preview:sample' ? '拼装中…' : '样例拼装'),
            h('button', {
              type: 'button', className: 'ta-btn', disabled: Boolean(busy),
              onClick: () => { void runPreview('actual') },
            }, busy === 'preview:actual' ? '读取中…' : '当前数据拼装'))
          return h('div', { className: 'ta-task-detail' },
            data.task.description ? h('p', { className: 'ta-hint' }, data.task.description) : null,
            h('div', { className: 'ta-task-meta' },
              h('span', null, `触发：${data.task.trigger}`),
              h('span', null, `执行：${data.task.executor === 'ta-session' ? 'Ta 会话' : '直调模型'}`)),
            h('div', { className: 'ta-task-meta' },
              h('span', null, `输出：${(data.outputs ?? []).join(' / ') || '无文件'}`),
              h('span', null, `工具：${(data.tools ?? []).join(' / ') || '无（直调模型）'}`)),
            (data.task.modes ?? []).length > 0
              ? h('div', { className: 'ta-task-stages' },
                  data.task.modes.map(mode => h('span', { className: 'ta-task-chip', key: mode.id }, mode.title)))
              : null,
            h('div', { className: 'ta-task-stages' },
              data.task.stages.map(stage => h('span', { className: 'ta-task-chip', key: stage.id },
                stage.title,
                stage.kind === 'judgment-writing' ? ' · 判断→写作' : '',
                stage.optional === 'weekly' ? ' · 每周整理' : (stage.optional ? ' · 可选' : '')))),
            promptGroup,
            materials,
            previewBar,
            message ? h('p', { className: 'ta-task-message' }, message) : null,
            preview.phase === 'loading' ? h('div', { className: 'ta-task-loading' }, '正在拼装实际提示词…') : null,
            preview.phase === 'failed' ? h('div', { className: 'ta-task-loading' }, preview.error) : null,
            preview.phase === 'ready' && preview.data ? renderPreview(preview.data) : null)
        }

        return h(Card, {
          title: '任务与素材',
          description: '5 个任务统一看定义、提示词来源、素材选择和实际拼装；素材方案只影响预注入素材。',
          badge: h(Badge, { tone: homeReady ? 'business' : 'idle' }, homeReady ? '5 个任务' : '待初始化'),
        },
        list.phase === 'loading' ? h('div', { className: 'ta-task-loading' }, '正在读取任务…') : null,
        list.phase === 'failed' ? h(Notice, { tone: 'warn' }, list.error) : null,
        list.phase === 'ready' && list.data
          ? h('div', { className: 'ta-task-list' },
              list.data.tasks.map(task => h('div', { className: `ta-task-row${openId === task.id ? ' is-open' : ''}`, key: task.id },
                h('button', {
                  type: 'button', className: 'ta-task-row-head',
                  'aria-expanded': openId === task.id,
                  onClick: () => toggleTask(task),
                },
                h('span', { className: 'ta-task-row-main' },
                  h('span', { className: 'ta-task-row-title' }, task.title),
                  h('span', { className: 'ta-hint' }, task.trigger)),
                h('span', { className: 'ta-task-row-mode' }, task.executor === 'ta-session' ? 'Ta 会话' : '直调'),
                h('span', { className: 'ta-prompt-chevron', 'aria-hidden': true }, openId === task.id ? '▴' : '▾')),
                openId === task.id ? renderDetail() : null)))
          : null)
      }

      function TaskRecipeCard({
        taskId, title, call, alive, homeReady, onDirtyChange, extra,
      }) {
        const [phase, setPhase] = React.useState('loading')
        const [expanded, setExpanded] = React.useState(taskId === 'chat')
        const [error, setError] = React.useState('')
        const [task, setTask] = React.useState(null)
        const [composition, setComposition] = React.useState(null)
        const [drafts, setDrafts] = React.useState({})
        const [detail, setDetail] = React.useState(null)
        const [materialDrafts, setMaterialDrafts] = React.useState({})
        const [openBlocks, setOpenBlocks] = React.useState({})
        const [preview, setPreview] = React.useState({ phase: 'idle', data: null, error: '', mode: '' })
        const [busy, setBusy] = React.useState('')
        const [message, setMessage] = React.useState('')
        const generation = React.useRef(0)
        const previewRef = React.useRef(0)
        const loadStarted = React.useRef(false)

        const materialEntries = React.useMemo(() => {
          if (!detail) return []
          const result = []
          const seen = new Set()
          for (const stage of detail.stages) {
            if (!stage.materials || seen.has(stage.materials.key)) continue
            seen.add(stage.materials.key)
            result.push({ ...stage.materials, title: stage.materials.key === 'outing' ? '出门历史' : stage.title })
          }
          return result
        }, [detail])

        const materialMap = React.useMemo(() => Object.fromEntries(materialEntries.map(entry => [entry.key, entry])), [materialEntries])

        const compDirty = Boolean(composition) && composition.paths.some(path => {
          const draft = drafts[path.id]
          if (!Array.isArray(draft)) return false
          return draft.some(block => {
            const original = path.blocks.find(item => item.id === block.id)
            return !original || original.enabled !== block.enabled || original.order !== block.order
          })
        })
        const materialDirty = Boolean(detail) && Object.entries(materialDrafts).some(([key, draft]) => {
          const entry = materialMap[key]
          return Boolean(entry) && JSON.stringify(draft) !== JSON.stringify(entry.profile)
        })
        const dirty = compDirty || materialDirty

        React.useEffect(() => {
          onDirtyChange?.(dirty)
          return () => onDirtyChange?.(false)
        }, [dirty, onDirtyChange])

        async function load({ keepDrafts = false } = {}) {
          const token = ++generation.current
          setPhase('loading')
          setError('')
          setPreview({ phase: 'idle', data: null, error: '', mode: '' })
          try {
            const [compositionData, detailData] = await Promise.all([
              call(`/tasks/${encodeURIComponent(taskId)}/composition`, { timeoutMs: 15000 }),
              call(`/tasks/${encodeURIComponent(taskId)}`, { timeoutMs: 15000 }),
            ])
            if (!alive.current || token !== generation.current) return
            const next = {}
            for (const path of compositionData.paths) {
              next[path.id] = path.blocks.map(block => ({ ...block }))
            }
            const materialNext = {}
            for (const stage of detailData.stages) {
              if (stage.materials) materialNext[stage.materials.key] = { ...stage.materials.profile }
            }
            setTask(detailData.task)
            setComposition(compositionData)
            if (!keepDrafts) setDrafts(next)
            setDetail(detailData)
            if (!keepDrafts) setMaterialDrafts(materialNext)
            setPhase('ready')
          } catch (cause) {
            if (alive.current && token === generation.current) {
              setPhase('failed')
              setError(errorMessage(cause))
            }
          }
        }

        React.useEffect(() => {
          if (!expanded || loadStarted.current) return
          loadStarted.current = true
          void load()
        }, [expanded])

        function pathBlocks(pathId) {
          return [...(drafts[pathId] ?? [])].sort((left, right) => left.order - right.order)
        }

        function updateBlock(pathId, blockId, patch) {
          setDrafts(current => ({
            ...current,
            [pathId]: (current[pathId] ?? []).map(block => block.id === blockId ? { ...block, ...patch } : block),
          }))
        }

        function moveBlock(pathId, index, delta) {
          setDrafts(current => {
            const blocks = [...(current[pathId] ?? [])].sort((left, right) => left.order - right.order)
            let target = index + delta
            while (target >= 0 && target < blocks.length && blocks[target].locked) target += delta
            if (target < 0 || target >= blocks.length || blocks[index].locked || blocks[target].locked) return current
            const swapped = blocks.map(block => ({ ...block }))
            const order = swapped[index].order
            swapped[index].order = swapped[target].order
            swapped[target].order = order
            return { ...current, [pathId]: swapped }
          })
        }

        async function persistComposition() {
          if (!composition) return false
          const paths = Object.fromEntries(Object.entries(drafts).map(([id, blocks]) => [
            id,
            blocks.map(block => ({ id: block.id, enabled: block.enabled, order: block.order })),
          ]))
          const saved = await call(`/tasks/${encodeURIComponent(taskId)}/composition`, {
            method: 'PUT',
            body: { revision: composition.revision, paths },
            timeoutMs: 15000,
          })
          const next = {}
          for (const path of saved.paths) next[path.id] = path.blocks.map(block => ({ ...block }))
          setComposition(saved)
          setDrafts(next)
          return true
        }

        async function saveComposition() {
          if (!composition || busy) return
          setBusy('composition')
          setMessage('')
          try {
            await persistComposition()
            if (alive.current) setMessage('配方已保存。')
          } catch (cause) {
            if (alive.current) {
              setMessage(errorMessage(cause))
              if (cause?.code === 'TASK_COMPOSITION_CONFLICT') {
                await load({ keepDrafts: true })
                if (alive.current) setMessage('配方已被其他任务或页面修改，已刷新版本；请确认后重新保存。')
              }
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        async function resetComposition() {
          if (!composition || busy) return
          if (!window.confirm('恢复默认配方会覆盖当前的块选择与顺序，继续？')) return
          setBusy('composition')
          setMessage('')
          try {
            const reset = await call(`/tasks/${encodeURIComponent(taskId)}/composition/reset`, {
              method: 'POST',
              body: { revision: composition.revision },
              timeoutMs: 15000,
            })
            const next = {}
            for (const path of reset.paths) next[path.id] = path.blocks.map(block => ({ ...block }))
            setComposition(reset)
            setDrafts(next)
            if (alive.current) setMessage('已恢复默认配方。')
          } catch (cause) {
            if (alive.current) {
              setMessage(errorMessage(cause))
              if (cause?.code === 'TASK_COMPOSITION_CONFLICT') {
                await load({ keepDrafts: true })
                if (alive.current) setMessage('配方已被其他任务或页面修改，已刷新版本；请确认后重新保存。')
              }
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        function updateMaterial(key, patch) {
          setMaterialDrafts(current => ({ ...current, [key]: { ...(current[key] ?? {}), ...patch } }))
        }

        async function saveMaterial(key) {
          if (!detail || busy) return
          setBusy(`material:${key}`)
          setMessage('')
          try {
            const saved = await call(`/tasks/profiles/${encodeURIComponent(key)}`, {
              method: 'PUT',
              body: { revision: detail.profileRevision, profile: materialDrafts[key] },
              timeoutMs: 15000,
            })
            setMaterialDrafts(current => ({ ...current, [key]: { ...saved.profile } }))
            setDetail(current => {
              if (!current) return current
              const stages = current.stages.map(stage => stage.materials?.key === key
                ? { ...stage, materials: { ...stage.materials, ...saved } }
                : stage)
              return { ...current, profileRevision: saved.revision, stages }
            })
            if (alive.current) setMessage('素材方案已保存。')
          } catch (cause) {
            if (alive.current) {
              setMessage(errorMessage(cause))
              if (cause?.code === 'TASK_PROFILE_CONFLICT') {
                await load({ keepDrafts: true })
                if (alive.current) setMessage('素材方案已被其他页面修改，已刷新；请确认后重新保存。')
              }
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        async function resetMaterial(key) {
          if (!detail || busy) return
          setBusy(`material:${key}`)
          setMessage('')
          try {
            const reset = await call(`/tasks/profiles/${encodeURIComponent(key)}/reset`, {
              method: 'POST',
              body: { revision: detail.profileRevision },
              timeoutMs: 15000,
            })
            setMaterialDrafts(current => ({ ...current, [key]: { ...reset.profile } }))
            setDetail(current => {
              if (!current) return current
              const stages = current.stages.map(stage => stage.materials?.key === key
                ? { ...stage, materials: { ...stage.materials, ...reset } }
                : stage)
              return { ...current, profileRevision: reset.revision, stages }
            })
            if (alive.current) setMessage('已恢复默认素材方案。')
          } catch (cause) {
            if (alive.current) {
              setMessage(errorMessage(cause))
              if (cause?.code === 'TASK_PROFILE_CONFLICT') {
                await load({ keepDrafts: true })
                if (alive.current) setMessage('素材方案已被其他页面修改，已刷新版本；请确认后重试。')
              }
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        async function runPreview(mode) {
          if (busy) return
          if (materialDirty) {
            setMessage('素材方案有未保存修改，请先点「保存素材」再预览。')
            return
          }
          if (compDirty) {
            setBusy('composition')
            try {
              await persistComposition()
            } catch (cause) {
              if (alive.current) {
                setMessage(errorMessage(cause))
                if (cause?.code === 'TASK_COMPOSITION_CONFLICT') {
                  await load({ keepDrafts: true })
                  if (alive.current) setMessage('配方已被其他页面修改，已刷新版本；请确认后重新预览。')
                }
              }
              if (alive.current) setBusy('')
              return
            }
            if (alive.current) setBusy('')
          }
          const token = ++previewRef.current
          setBusy(`preview:${mode}`)
          setPreview({ phase: 'loading', data: null, error: '', mode })
          try {
            const data = await call(`/tasks/${encodeURIComponent(taskId)}/preview`, {
              method: 'POST',
              body: { mode },
              timeoutMs: 30000,
            })
            if (alive.current && token === previewRef.current) {
              setPreview({ phase: 'ready', data, error: '', mode })
            }
          } catch (cause) {
            if (alive.current && token === previewRef.current) {
              setPreview({ phase: 'failed', data: null, error: errorMessage(cause), mode })
            }
          } finally {
            if (alive.current) setBusy('')
          }
        }

        function goEdit(editor) {
          const target = editor === 'review-prompts'
            ? 'task-review-prompts'
            : (editor === 'outing-prompts' ? 'task-outing-prompts' : '')
          if (!target) {
            setMessage(editor === 'persona' ? '人格与称呼在“人设”里编辑。' : '这个块由程序维护，只读。')
            return
          }
          const root = document.getElementById(target)
          root?.closest('details')?.setAttribute('open', '')
          const toggle = root?.querySelector('[data-prompt-editor]')
          if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click()
          root?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }

        function roleLabel(role) {
          return ({ system: '系统', input: '输入', user: '情境', tools: '工具', contract: '契约' })[role] ?? '内容'
        }

        function renderBlock(path, block, index) {
          const open = Boolean(openBlocks[`${path.id}:${block.id}`])
          return h('div', { className: `ta-task-block${block.locked ? ' is-locked' : ''}`, key: `${path.id}:${block.id}` },
            h('div', { className: 'ta-task-block-main' },
              h('label', { className: 'ta-task-block-check' },
                h('input', {
                  type: 'checkbox',
                  checked: block.enabled,
                  disabled: block.locked,
                  onChange: event => updateBlock(path.id, block.id, { enabled: event.target.checked }),
                }),
                h('span', { className: 'ta-task-block-title' }, block.title)),
              h('span', { className: 'ta-task-block-role' }, roleLabel(block.role)),
              block.locked ? h('span', { className: 'ta-task-block-lock' }, '锁定') : null,
              h('div', { className: 'ta-task-block-actions' },
                h('button', {
                  type: 'button', className: 'ta-task-icon-btn', 'aria-label': '上移',
                  disabled: block.locked, onClick: () => moveBlock(path.id, index, -1),
                }, '↑'),
                h('button', {
                  type: 'button', className: 'ta-task-icon-btn', 'aria-label': '下移',
                  disabled: block.locked, onClick: () => moveBlock(path.id, index, 1),
                }, '↓'),
                h('button', {
                  type: 'button', className: 'ta-task-icon-btn',
                  'aria-expanded': open,
                  onClick: () => setOpenBlocks(current => ({
                    ...current,
                    [`${path.id}:${block.id}`]: !current[`${path.id}:${block.id}`],
                  })),
                }, open ? '收起' : '配置'))),
            open ? h('div', { className: 'ta-task-block-detail' },
              h('p', { className: 'ta-hint' },
                block.locked
                  ? '这是任务必需块，不能取消或移动。'
                  : '块顺序只影响这一段上下文；内容仍由对应编辑器或运行时提供。'),
              block.editor ? h('button', {
                type: 'button', className: 'ta-btn ta-task-edit',
                onClick: () => goEdit(block.editor),
              }, block.editor === 'persona' ? '去人设编辑' : '去编辑内容') : null) : null)
        }

        function renderPath(path, { defaultOpen = false } = {}) {
          const blocks = pathBlocks(path.id)
          const enabled = blocks.filter(block => block.enabled).length
          return h('details', { className: 'ta-task-recipe-path', key: path.id, open: defaultOpen },
            h('summary', null,
              h('span', null, path.title),
              h('span', { className: 'ta-hint' }, `${enabled}/${blocks.length} 块`)),
            h('div', { className: 'ta-task-block-list' }, blocks.map((block, index) => renderBlock(path, block, index))))
        }

        function materialFields(entry) {
          const key = entry.key
          const profile = materialDrafts[key] ?? entry.profile
          const isOuting = key === 'outing'
          if (isOuting) {
            return h('div', { className: 'ta-task-fields' },
              h(Field, { label: '带入最近几次出门' },
                h('input', {
                  type: 'number', min: 1, max: 10, value: profile.historyCount ?? 3,
                  onChange: event => updateMaterial(key, { historyCount: Number(event.target.value) }),
                })))
          }
          return h('div', { className: 'ta-task-fields' },
            h(Field, { label: '时间范围' },
              h('select', {
                value: profile.timeRange ?? 'day',
                onChange: event => updateMaterial(key, { timeRange: event.target.value }),
              },
              h('option', { value: 'day' }, '当天'),
              h('option', { value: 'days7' }, '最近 7 天'),
              h('option', { value: 'all' }, '全部已收集（近 7 天）'))),
            h(Field, { label: '素材类型' },
              h('div', { className: 'ta-task-types' },
                [
                  ['chat', '聊天'], ['outing', '出门'], ['note', '笔记'],
                  ['diary', '日记'], ['appraisal', '情绪'], ['correction', '纠正'],
                ].map(([id, label]) => h('label', { key: id, className: 'ta-task-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: Array.isArray(profile.types) && profile.types.includes(id),
                    onChange: event => {
                      const next = new Set(Array.isArray(profile.types) ? profile.types : [])
                      if (event.target.checked) next.add(id)
                      else next.delete(id)
                      updateMaterial(key, { types: [...next] })
                    },
                  }),
                  label)))),
            h(Field, { label: '已消费素材' },
              h('label', { className: 'ta-task-check' },
                h('input', {
                  type: 'checkbox',
                  checked: profile.includeConsumed !== false,
                  onChange: event => updateMaterial(key, { includeConsumed: event.target.checked }),
                }),
                '作为背景带入')),
            h(Field, { label: '字数上限' },
              h('input', {
                type: 'number', min: 1000, max: 12000, step: 500, value: profile.maxChars ?? 12000,
                onChange: event => updateMaterial(key, { maxChars: Number(event.target.value) }),
              })))
        }

        function renderMaterial(entry) {
          if (!entry) return null
          const key = entry.key
          return h('details', { className: 'ta-task-material', key: `material:${key}` },
            h('summary', { className: 'ta-task-material-summary' },
              h('div', { className: 'ta-task-section-head' },
                h('span', { className: 'ta-task-section-title' }, `素材 · ${entry.title}`),
                h('span', { className: `ta-prompt-state${entry.isCustom ? ' is-custom' : ''}` },
                  entry.isCustom ? '已修改' : '默认'))),
            entry.hint ? h('p', { className: 'ta-hint' }, entry.hint) : null,
            materialFields(entry),
            h('div', { className: 'ta-task-actions' },
              h('button', {
                type: 'button', className: 'ta-btn ta-btn--primary',
                disabled: Boolean(busy),
                onClick: () => { void saveMaterial(key) },
              }, busy === `material:${key}` ? '保存中…' : '保存素材'),
              h('button', {
                type: 'button', className: 'ta-btn',
                disabled: Boolean(busy),
                onClick: () => { void resetMaterial(key) },
              }, '恢复默认')),
            h('p', { className: 'ta-hint' }, '时间范围作用于本次运行已收集的素材（最多近 7 天）；笔记总是带入当前内容。'))
        }

        function previewSection(item) {
          return h('details', { className: 'ta-task-preview-section', key: item.id },
            h('summary', null,
              h('span', null, item.title),
              h('span', { className: 'ta-task-role' }, roleLabel(item.role))),
            h('pre', { className: 'ta-task-pre' }, item.text))
        }

        function renderPreview(data) {
          return h('div', { className: 'ta-task-preview' },
            h('div', { className: 'ta-task-preview-meta' },
              h(Badge, { tone: data.mode === 'actual' ? 'business' : 'idle' },
                data.mode === 'actual' ? '当前数据' : '样例'),
              h('span', { className: 'ta-hint' }, `${data.stats?.chars ?? 0} 字`)),
            (data.warnings ?? []).map(warning => h('p', { className: 'ta-task-warning', key: warning }, warning)),
            h('div', { className: 'ta-task-sections' }, (data.sections ?? []).map(previewSection)),
            (data.stages ?? []).map(stage => h('div', { className: 'ta-task-stage', key: stage.id },
              h('div', { className: 'ta-task-stage-head' },
                h('span', { className: 'ta-task-stage-title' }, stage.title),
                h('span', { className: 'ta-hint' }, stage.kind === 'judgment-writing' ? '判断 → 写作' : (stage.optional === 'weekly' ? '每周整理' : (stage.optional ? '可选阶段' : '单阶段')))),
              (stage.sections ?? []).map(previewSection))))
        }

        function renderContent() {
          if (!expanded) {
            return h('div', { className: 'ta-task-collapsed' },
              h('p', { className: 'ta-hint' }, '默认配方已准备好。展开后可以勾选、排序上下文块，并预览完整提示词。'),
              h('button', {
                type: 'button', className: 'ta-btn ta-btn--primary',
                onClick: () => setExpanded(true),
              }, '展开配方'))
          }
          if (phase === 'loading') return h('p', { className: 'ta-muted' }, '正在读取任务配方…')
          if (phase === 'failed') {
            return h(Notice, {
              tone: 'warn',
              action: h('button', {
                type: 'button', className: 'ta-btn',
                onClick: () => { loadStarted.current = true; void load() },
              }, '重试'),
            }, error)
          }
          if (!composition || !detail || !task) return null
          const paths = composition.paths
          const pathById = Object.fromEntries(paths.map(path => [path.id, path]))
          const seenMaterials = new Set()
          const materialFor = key => {
            if (!key || seenMaterials.has(key)) return null
            const entry = materialMap[key]
            if (!entry) return null
            seenMaterials.add(key)
            return renderMaterial(entry)
          }
          let body
          if (taskId === 'review') {
            const groups = [
              { title: '情绪整理', paths: ['review.emotion'], material: 'review.emotion' },
              { title: '最近记着的事', paths: ['review.recent.judgment', 'review.recent.writing'], material: 'review.recent' },
              { title: '对自己的理解', paths: ['review.self.judgment', 'review.self.writing'], material: 'review.self' },
              { title: '对对方的认识', paths: ['review.user.judgment', 'review.user.writing'], material: 'review.user' },
            ]
            body = groups.map(group => h('div', { className: 'ta-task-recipe-group', key: group.title },
              h('div', { className: 'ta-task-section-head' },
                h('span', { className: 'ta-task-section-title' }, group.title),
                h('span', { className: 'ta-hint' }, group.paths.map(id => pathById[id]?.title).filter(Boolean).join(' / '))),
              group.paths.map(id => pathById[id] ? renderPath(pathById[id], { defaultOpen: false }) : null),
              materialFor(group.material)))
          } else {
            body = paths.map((path, index) => renderPath(path, { defaultOpen: index === 0 }))
            body.push(materialFor(taskId === 'diary' ? 'diary' : (taskId === 'outing' ? 'outing' : null)))
          }
          return h('div', { className: 'ta-task-recipe' },
            h('div', { className: 'ta-task-recipe-top' },
              h('button', {
                type: 'button', className: 'ta-btn ta-btn--ghost',
                onClick: () => {
                  if (dirty && !window.confirm('当前任务配方有未保存修改，收起后仍会保留；确定收起？')) return
                  setExpanded(false)
                },
              }, '收起配方')),
            h('p', { className: 'ta-hint' }, task.description),
            h('div', { className: 'ta-task-meta' },
              h('span', null, `触发：${task.trigger}`),
              h('span', null, `执行：${task.executor === 'ta-session' ? 'Ta 会话' : '直调模型'}`)),
            (task.modes ?? []).length > 0
              ? h('div', { className: 'ta-task-stages' }, task.modes.map(mode => h('span', { className: 'ta-task-chip', key: mode.id }, mode.title)))
              : null,
            extra ? h('details', { className: 'ta-task-extra' },
              h('summary', null, '调度与高级设置'),
              extra) : null,
            h('div', { className: 'ta-task-recipe-paths' }, body),
            h('div', { className: 'ta-task-actions' },
              h('button', {
                type: 'button', className: 'ta-btn ta-btn--primary',
                disabled: Boolean(busy) || !compDirty,
                onClick: () => { void saveComposition() },
              }, busy === 'composition' ? '保存中…' : '保存配方'),
              h('button', {
                type: 'button', className: 'ta-btn',
                disabled: Boolean(busy),
                onClick: () => { void resetComposition() },
              }, '恢复默认配方')),
            message ? h('p', { className: 'ta-task-message' }, message) : null,
            h('div', { className: 'ta-task-preview-bar' },
              h('button', {
                type: 'button', className: 'ta-btn ta-btn--primary',
                disabled: Boolean(busy),
                onClick: () => { void runPreview('sample') },
              }, busy === 'preview:sample' ? '拼装中…' : '样例预览'),
              h('button', {
                type: 'button', className: 'ta-btn',
                disabled: Boolean(busy),
                onClick: () => { void runPreview('actual') },
              }, busy === 'preview:actual' ? '读取中…' : '当前数据预览'),
              h('span', { className: 'ta-hint' }, '预览前会保存当前配方。')),
            preview.phase === 'loading' ? h('p', { className: 'ta-muted' }, '正在拼装…') : null,
            preview.phase === 'failed' ? h(Notice, { tone: 'warn' }, preview.error) : null,
            preview.phase === 'ready' && preview.data ? renderPreview(preview.data) : null)
        }

        return h(Card, {
          title,
          description: '按任务组织上下文块；锁定块不能取消，非锁定块可调整顺序。',
          badge: h(Badge, { tone: dirty ? 'business' : 'idle' }, dirty ? '已修改' : (phase === 'ready' ? '已保存' : (homeReady ? '任务' : '待初始化'))),
        }, renderContent())
      }

      function OutingCard({ config, call, alive }) {
        const draft = config.draft
        const saving = config.saving
        const [outingState, reloadOuting] = useResource('/outing', call, alive)
        const [expanded, setExpanded] = React.useState(false)
        const [customOpen, setCustomOpen] = React.useState(false)
        const [keyword, setKeyword] = React.useState('')
        const [busy, setBusy] = React.useState('')
        const [actionMessage, setActionMessage] = React.useState('')
        const [actionError, setActionError] = React.useState('')
        const busyRef = React.useRef(false)
        const keywordDirtyRef = React.useRef(false)

        const outing = outingState.data
        const today = (outing && outing.today) || {}
        const plan = today.plan || null
        const budget = (outing && outing.budget) || {}
        const history = Array.isArray(outing && outing.history) ? outing.history : []
        const latest = history.length > 0 ? history[0] : null
        const currency = budget.currency || 'CNY'
        const initialized = Boolean(outing && outing.initialized)
        const apiUnavailable = outingState.phase === 'unavailable'
          || (outingState.phase === 'error' && !outing)
        const busyNow = Boolean(busy)
        const blocker = outingRunBlockedReason(outing)
        const activeBudget = budget.active && typeof budget.active === 'object' ? budget.active : null
        const trendSources = Array.isArray(draft.outingTrendSources) ? draft.outingTrendSources : []
        const deepenValue = Number(draft.outingDeepenWeight)
        const exploreValue = Number.isFinite(deepenValue)
          ? Math.max(0, Math.min(100, 100 - deepenValue))
          : ''
        const runtimeError = actionError
          || (outingState.phase === 'error' ? outingState.error : '')
          || (outingState.phase === 'unavailable' ? '出门接口不可用，请确认 dsh-ta 设置服务已挂载。' : '')

        React.useEffect(() => {
          if (outingState.phase !== 'ready' || !outing || keywordDirtyRef.current) return
          const next = plan && plan.keyword ? String(plan.keyword) : ''
          setKeyword(previous => previous === next ? previous : next)
        }, [outingState.phase, outing, plan])

        React.useEffect(() => {
          const running = Boolean(today.active || (plan && plan.status === 'running'))
          if (!running) return undefined
          const timer = setInterval(() => {
            if (alive.current) void reloadOuting()
          }, 5000)
          return () => clearInterval(timer)
        }, [alive, reloadOuting, today.active, plan])

        async function runAction(kind, task) {
          if (busyRef.current) return
          busyRef.current = true
          setBusy(kind)
          setActionMessage('')
          setActionError('')
          try {
            const message = await task()
            if (!alive.current) return
            await reloadOuting()
            if (!alive.current) return
            setActionMessage(message || '')
          } catch (cause) {
            if (!alive.current || (cause && cause.cancelled)) return
            setActionError(errorMessage(cause))
          } finally {
            busyRef.current = false
            if (alive.current) setBusy('')
          }
        }

        function saveKeyword() {
          const value = keyword.trim()
          void runAction('today', async () => {
            await call('/outing/next', { method: 'PUT', body: { keyword: value } })
            keywordDirtyRef.current = false
            if (alive.current) setKeyword(value)
            return value ? '已为下一次出门保存关键词；随机候选已清空。' : '已清空；下一次出门按权重/随机。'
          })
        }

        function randomize() {
          void runAction('random', async () => {
            const result = await call('/outing/random', { method: 'POST', body: {}, timeoutMs: 30000 })
            if (result && result.stale) {
              return '关键词或随机设置已变化，这次候选没有覆盖最新设置；请重试。'
            }
            keywordDirtyRef.current = false
            if (alive.current) setKeyword('')
            const count = Number(result && result.count)
            return `已随机（隐藏）· ${Number.isFinite(count) ? count : 0} 个候选，供下一次出门使用，可反复重抽。`
          })
        }

        function clearToday() {
          void runAction('clear', async () => {
            await call('/outing/random', { method: 'DELETE' })
            await call('/outing/next', { method: 'PUT', body: { keyword: '' } })
            keywordDirtyRef.current = false
            if (alive.current) setKeyword('')
            return '已清除下一次出门的关键词与随机候选；留空自动。'
          })
        }

        function runNow() {
          const value = keyword.trim()
          void runAction('run', async () => {
            const result = await call('/outing/run', {
              method: 'POST',
              body: value ? { keyword: value } : {},
              timeoutMs: 30000,
            })
            keywordDirtyRef.current = false
            if (alive.current) setKeyword('')
            const sessionId = result && result.sessionId ? String(result.sessionId) : ''
            return sessionId ? `已开始出门（会话 ${sessionId.slice(0, 8)}）` : '已开始出门'
          })
        }

        function textField(name, placeholder) {
          return h('input', {
            className: 'ta-input',
            value: draft[name] == null ? '' : draft[name],
            placeholder,
            disabled: saving,
            onChange: event => config.update(name, event.target.value),
          })
        }

        function numberField(name, min, max) {
          return h('input', {
            className: 'ta-input ta-input--number',
            type: 'number',
            min,
            max,
            value: draft[name] == null ? '' : draft[name],
            disabled: saving,
            onChange: event => config.update(name, event.target.value === '' ? '' : Number(event.target.value)),
          })
        }

        const runtimeDisabled = saving || !initialized || busyNow

        const body = () => h(React.Fragment, null,
          h('p', { className: 'ta-status-line' },
            h('span', { className: 'ta-status-label' }, '状态'),
            h('span', { className: 'ta-muted' }, apiUnavailable
              ? '出门接口不可用；需要重载 dsh-ta Host 插件后再刷新页面'
              : describeOutingToday(outing))),
          h(Toggle, {
            label: '自动出门',
            hint: '按时间窗自动计划一次出门；关闭后只能手动“现在出门”。',
            checked: Boolean(draft.outingEnabled),
            disabled: saving,
            onChange: value => config.update('outingEnabled', value),
          }),
          h(Field, { label: '时间窗', hint: '24 小时制 HH:MM；例如 09:00 — 21:30。' },
            h('div', { className: 'ta-inline' },
              textField('outingWindowStart', '09:00'),
              h('span', { className: 'ta-muted' }, '—'),
              textField('outingWindowEnd', '21:30'))),
          h(Field, {
            label: '下一次出门关键词',
            hint: '只对下一次出门生效，出门开始后自动清空；留空则按模式权重自动抽取。保存关键词会清空随机候选。',
          },
          h('div', { className: 'ta-inline' },
            h('input', {
              className: 'ta-input ta-input--grow',
              value: keyword,
              placeholder: '留空自动',
              disabled: runtimeDisabled,
              onChange: event => {
                keywordDirtyRef.current = true
                setKeyword(event.target.value)
              },
              onKeyDown: event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  saveKeyword()
                }
              },
            }),
            h(ActionButton, {
              disabled: runtimeDisabled,
              busy: busy === 'today',
              onClick: saveKeyword,
            }, '保存关键词'),
            h(ActionButton, {
              disabled: runtimeDisabled,
              busy: busy === 'random',
              onClick: randomize,
            }, '随机'),
            h(ActionButton, {
              variant: 'ghost',
              disabled: runtimeDisabled,
              busy: busy === 'clear',
              onClick: clearToday,
            }, '清除'))),
          h(Field, {
            label: '模式权重',
            hint: Number.isFinite(deepenValue)
              ? `深入 ${Math.round(deepenValue)}% / 探索 ${Math.round(exploreValue)}%；只影响自动抽签。`
              : '深入 0–100；探索自动为 100 - 深入。',
          }, h('div', { className: 'ta-inline' },
            numberField('outingDeepenWeight', 0, 100),
            h('span', { className: 'ta-muted' }, '深入 %'))),
          h(Field, { label: '随机来源' },
            h('select', {
              className: 'ta-select',
              value: draft.outingRandomSource || 'hybrid',
              disabled: saving,
              onChange: event => config.update('outingRandomSource', event.target.value),
            }, OUTING_RANDOM_SOURCE_OPTIONS.map(option => h('option', {
              key: option.value,
              value: option.value,
            }, option.label)))),
          h('div', { className: 'ta-field' },
            h('span', { className: 'ta-label' }, '当下层'),
            h('div', { className: 'ta-check-row' },
              OUTING_TREND_SOURCE_OPTIONS.map(option => {
                const checked = trendSources.includes(option.id)
                return h('label', { key: option.id, className: 'ta-check' },
                  h('input', {
                    type: 'checkbox',
                    checked,
                    disabled: saving,
                    onChange: event => {
                      const next = event.target.checked
                        ? [...trendSources.filter(id => id !== option.id), option.id]
                        : trendSources.filter(id => id !== option.id)
                      config.update('outingTrendSources', next)
                    },
                  }),
                  h('span', { className: 'ta-check-copy' },
                    h('span', { className: 'ta-check-title' }, option.label)))
              })),
            h('span', { className: 'ta-hint' }, '随机来源包含“当下”时使用；可多选。')),
          h('div', { className: 'ta-fold' },
            h('button', {
              type: 'button',
              className: 'ta-fold-head',
              'aria-expanded': customOpen,
              'aria-controls': 'ta-outing-custom',
              onClick: () => setCustomOpen(value => !value),
            },
            h('span', { className: 'ta-fold-path' }, '自定义 API'),
            h('span', { className: 'ta-fold-action' }, customOpen ? '收起' : '展开'),
            h('span', { className: 'ta-fold-chevron', 'aria-hidden': true }, customOpen ? '▴' : '▾')),
            customOpen ? h('div', { id: 'ta-outing-custom', className: 'ta-fold-body' },
              h(Field, { label: 'URL', hint: '随机来源选“自定义”时使用；留空表示不启用。' },
                textField('outingCustomUrl', 'https://…')),
              h(Field, { label: 'JSON 路径', hint: '从响应里取候选数组的字段路径，例如 data.items。' },
                textField('outingCustomJsonPath', 'data.items')),
              h(Field, { label: 'Header', hint: '可选，形如 Key: value。' },
                textField('outingCustomHeader', 'Authorization: Bearer …')),
              h(Field, { label: '超时（毫秒）', hint: '1000–60000。' },
                numberField('outingCustomTimeoutMs', 1000, 60000))) : null),
          h(Toggle, {
            label: '金额上限',
            hint: '计入自由出门 + 22:45 辖区 + 聊天里的出门 turn；回顾/心跳不计。',
            checked: Boolean(draft.outingBudgetEnabled),
            disabled: saving,
            onChange: value => config.update('outingBudgetEnabled', value),
          }),
          h('div', { className: 'ta-inline' },
            h(Field, { label: '每天最多（元）' }, numberField('outingBudgetPerDayCny', 0)),
            h(Field, { label: '单次最多（元）' }, numberField('outingBudgetPerTripCny', 0)),
            h(Field, { label: '未定价 token 上限' }, numberField('outingUnpricedTokenCap', 1000))),
          h('dl', { className: 'ta-facts' },
            h(Fact, {
              label: '今日已用',
              value: outing
                ? (budget.enabled
                    ? `${formatOutingMoney(budget.spentToday, currency)} / ${formatOutingMoney(budget.perDay, currency)}（剩 ${formatOutingMoney(budget.remainingToday, currency)}）`
                    : '未启用金额上限')
                : '正在读取…',
            }),
            h(Fact, {
              label: '本次',
              value: today.active && activeBudget
                ? `${formatOutingMoney(activeBudget.spentCny, currency)} / ${activeBudget.limitCny == null ? '不限' : formatOutingMoney(activeBudget.limitCny, currency)}`
                : '没有进行中的出门',
            }),
            h(Fact, {
              label: '未定价',
              value: budget.hasUnpriced
                ? `今日有 ${Number(budget.unpricedTurns) || 0} 次未定价 turn，按 token 上限兜底。`
                : (outing ? '今日没有未定价 turn。' : '正在读取…'),
            })),
          h('div', { className: 'ta-outing-block' },
            h('p', { className: 'ta-status-line' },
              h('span', { className: 'ta-status-label' }, '今天'),
              h('span', { className: 'ta-muted' }, describeOutingPlan(plan))),
            h('p', { className: 'ta-hint' },
              `今日已出门 ${Number.isFinite(Number(today.count)) ? Number(today.count) : 0} / ${Number.isFinite(Number(today.limit)) ? Number(today.limit) : '—'} 次；手动出门也计入上限。`),
            h('div', { className: 'ta-actions' },
              h(ActionButton, {
                variant: 'primary',
                disabled: saving || !initialized || busyNow || Boolean(blocker),
                busy: busy === 'run',
                onClick: runNow,
              }, busy === 'run' ? '正在出门…' : '现在出门'),
              blocker ? h('span', { className: 'ta-hint' }, blocker) : null)),
          h('dl', { className: 'ta-facts' },
            h(Fact, { label: '最近一次', value: describeOutingLatest(latest, currency) })),
          actionMessage ? h(Notice, { tone: 'success' }, actionMessage) : null,
          runtimeError ? h(Notice, { tone: 'error' }, runtimeError) : null)

        return h(Card, {
          title: '出门 · 探索',
          description: '修改后从下一次出门开始生效；第一版只接 web。',
          badge: h(Badge, {
            tone: apiUnavailable ? 'warn' : (initialized ? 'business' : 'idle'),
          }, apiUnavailable ? '接口不可用' : (initialized ? '已初始化' : '未初始化')),
        },
        h('button', {
          type: 'button',
          className: 'ta-fold-head',
          'aria-expanded': expanded,
          onClick: () => setExpanded(value => !value),
        },
        h('span', { className: 'ta-fold-path' }, expanded
          ? '收起设置：自动出门、下一次关键词、随机、金额与今天状态'
          : (apiUnavailable ? '出门接口不可用；需要重载 dsh-ta Host 插件' : describeOutingToday(outing))),
        h('span', { className: 'ta-fold-action' }, expanded ? '收起' : '展开'),
        h('span', { className: 'ta-fold-chevron', 'aria-hidden': true }, expanded ? '▴' : '▾')),
        expanded ? h('div', { className: 'ta-fold-body' }, body()) : null)
      }

      const RECIPE_TASKS = [
        { id: 'chat', title: '日常会话' },
        { id: 'review', title: '回顾' },
        { id: 'diary', title: '日记' },
        { id: 'workspace', title: '工作区调研' },
        { id: 'outing', title: '外出' },
      ]

      function AdvancedPage({
        config, status, call, alive, onDirtyChange, promptDirty,
        onReviewPromptsDirty, onOutingPromptsDirty, onTaskCenterDirty,
      }) {
        const draft = config.draft
        const ready = config.phase === 'ready' && Boolean(draft)
        const saving = config.saving
        const jurisdictionArray = parseJurisdictions(config.jurisdictionText)
        const dirty = Boolean(draft && config.baseline) && (
          ADVANCED_FIELDS.some(name => JSON.stringify(draft[name]) !== JSON.stringify(config.baseline[name]))
          || JSON.stringify(jurisdictionArray) !== JSON.stringify(config.baseline.jurisdictions))
        const [recipeDirty, setRecipeDirty] = React.useState({})
        const anyRecipeDirty = Object.values(recipeDirty).some(Boolean)
        const recipeCallbacks = React.useMemo(() => Object.fromEntries(RECIPE_TASKS.map(task => [
          task.id,
          value => setRecipeDirty(current => current[task.id] === value ? current : { ...current, [task.id]: value }),
        ])), [])

        React.useEffect(() => {
          onTaskCenterDirty?.(anyRecipeDirty)
        }, [anyRecipeDirty, onTaskCenterDirty])

        React.useEffect(() => {
          onDirtyChange?.(dirty)
          return () => onDirtyChange?.(false)
        }, [dirty, onDirtyChange])

        React.useEffect(() => {
          if (!dirty && !promptDirty) return undefined
          const handler = event => {
            event.preventDefault()
            event.returnValue = ''
          }
          window.addEventListener('beforeunload', handler)
          return () => window.removeEventListener('beforeunload', handler)
        }, [dirty, promptDirty])

        async function saveAdvanced() {
          if (!ready || saving) return
          if (!status || status.initialized !== true) {
            config.showError('先创建 TA 的家，才能保存高级设置。')
            return
          }
          const target = {
            ...draft,
            jurisdictions: jurisdictionArray,
            outingTrendSources: Array.isArray(draft.outingTrendSources) ? draft.outingTrendSources : [],
          }
          if (target.jurisdictions.some(root => root === '/' || root === '~')) {
            config.showError('目录不能是 / 或 ~。')
            return
          }
          if (!Number.isInteger(target.captureInterval) || target.captureInterval < 1 || target.captureInterval > 60) {
            config.showError('捕获间隔必须是 1–60 的整数。')
            return
          }
          if (!Number.isInteger(target.stickerMinGapMinutes) || target.stickerMinGapMinutes < 0 || target.stickerMinGapMinutes > 1440) {
            config.showError('表情最小间隔必须是 0–1440 的整数（分钟）。')
            return
          }
          if (!Number.isInteger(target.stickerMaxPerDay) || target.stickerMaxPerDay < 1 || target.stickerMaxPerDay > 100) {
            config.showError('每日表情上限必须是 1–100 的整数。')
            return
          }
          for (const clock of [
            target.heartbeatActiveStart,
            target.heartbeatActiveEnd,
            target.jurisdictionOutingTime,
            target.outingWindowStart,
            target.outingWindowEnd,
          ]) {
            if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(clock))) {
              config.showError(`时间格式应为 HH:MM，当前是 ${clock}。`)
              return
            }
          }
          if (String(target.outingWindowStart) >= String(target.outingWindowEnd)) {
            config.showError('出门时间窗的结束时间必须晚于开始时间。')
            return
          }
          if (!Number.isInteger(target.outingDeepenWeight) || target.outingDeepenWeight < 0 || target.outingDeepenWeight > 100) {
            config.showError('模式权重必须是 0–100 的整数。')
            return
          }
          for (const name of ['outingBudgetPerDayCny', 'outingBudgetPerTripCny']) {
            if (typeof target[name] !== 'number' || !Number.isFinite(target[name]) || target[name] < 0) {
              config.showError('金额上限必须是不小于 0 的数字。')
              return
            }
          }
          if (!Number.isInteger(target.outingUnpricedTokenCap) || target.outingUnpricedTokenCap < 1000 || target.outingUnpricedTokenCap > 10000000) {
            config.showError('未定价 token 上限必须是 1000–10000000 的整数。')
            return
          }
          if (!Number.isInteger(target.outingCustomTimeoutMs) || target.outingCustomTimeoutMs < 1000 || target.outingCustomTimeoutMs > 60000) {
            config.showError('自定义 API 超时必须是 1000–60000 的整数（毫秒）。')
            return
          }
          if (target.outingCustomUrl && !isHttpUrl(target.outingCustomUrl)) {
            config.showError('自定义 API 的 URL 必须是 http(s) 地址；留空表示不启用。')
            return
          }
          if (target.timezone) {
            try {
              new Intl.DateTimeFormat('en-US', { timeZone: target.timezone })
            } catch {
              config.showError(`无效时区：${target.timezone}。`)
              return
            }
          }
          await config.save({
            fields: ADVANCED_FIELDS,
            target,
            successMessage: '已保存。出门相关设置从下一次出门开始生效。',
          })
        }

        function restoreDefaults() {
          if (!draft || saving) return
          const next = { ...draft }
          const configPageOnly = new Set(['addressAs', 'imOwnerOnly'])
          for (const name of ADVANCED_FIELDS) {
            // 称呼/IM 注入在「人设」页维护，高级页的“恢复默认值”不覆盖它们。
            if (configPageOnly.has(name)) continue
            next[name] = Array.isArray(ADVANCED_DEFAULTS[name])
              ? ADVANCED_DEFAULTS[name].slice()
              : ADVANCED_DEFAULTS[name]
          }
          config.replaceDraft(next)
          config.setJurisdictionText(ADVANCED_DEFAULTS.jurisdictions.join('\n'))
          config.showMessage('已填入默认值；点击「保存配置」后生效。')
        }

        function textInput(name, placeholder) {
          return h('input', {
            className: 'ta-input',
            value: draft[name] == null ? '' : draft[name],
            placeholder,
            disabled: saving,
            onChange: event => config.update(name, event.target.value),
          })
        }

        function numberInput(name, min, max) {
          return h('input', {
            className: 'ta-input ta-input--number',
            type: 'number',
            min,
            max,
            value: draft[name] == null ? '' : draft[name],
            disabled: saving,
            onChange: event => config.update(name, Number(event.target.value)),
          })
        }

        return h('div', { className: 'ta-page' },
          h(PageHeader, {
            overline: 'ADVANCED',
            title: '高级',
            description: '按任务选择上下文块、素材和顺序；每张卡都能预览完整提示词。全局捕获、时区与目录在下方。',
          }),
          RECIPE_TASKS.map(task => h(TaskRecipeCard, {
            key: task.id,
            taskId: task.id,
            title: task.title,
            call,
            alive,
            homeReady: Boolean(status && status.initialized),
            onDirtyChange: recipeCallbacks[task.id],
            extra: ready
              ? (task.id === 'review'
                  ? h(ReviewSettingsCard, { status, config })
                  : (task.id === 'outing' ? h(OutingCard, { config, call, alive }) : null))
              : null,
          })),
          h('details', { className: 'ta-raw-prompts' },
            h('summary', null, '提示词原文（高级）'),
            h('div', { id: 'task-review-prompts' },
              h(ReviewPromptsCard, {
                call,
                alive,
                homeReady: Boolean(status && status.initialized),
                onDirtyChange: onReviewPromptsDirty,
              })),
            h('div', { id: 'task-outing-prompts' },
              h(OutingPromptsCard, {
                call,
                alive,
                homeReady: Boolean(status && status.initialized),
                onDirtyChange: onOutingPromptsDirty,
              }))),
          config.phase === 'unavailable'
            ? h(Notice, {
                tone: 'warn',
                action: h(ActionButton, { onClick: config.reload }, '重新读取'),
              }, config.message || '配置服务不可用。')
            : null,
          config.phase === 'loading'
            ? h(Card, null, h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取配置…'))
            : null,
          ready
            ? h(React.Fragment, null,
                h(Card, { title: '对话捕获', description: '控制日常对话送入 ReMe 长期记忆的节奏。' },
                  h(Toggle, {
                    label: '启用对话捕获',
                    hint: '关闭后不把日常对话送入长期记忆。',
                    checked: Boolean(draft.captureEnabled),
                    disabled: saving,
                    onChange: value => config.update('captureEnabled', value),
                  }),
                  h(Field, { label: '每几轮封一批', hint: '1–60 的整数。' },
                    numberInput('captureInterval', 1, 60))),
                h(Card, { title: '夜间任务', description: '这些任务在本地运行，不需要每天手动点。' },
                  h(Toggle, {
                    label: '22:30 ReMe 整理',
                    checked: Boolean(draft.dreamEnabled),
                    disabled: saving,
                    onChange: value => config.update('dreamEnabled', value),
                  }),
                  h(Toggle, {
                    label: '02:00 清理旧出门记录',
                    checked: Boolean(draft.outingCleanupEnabled),
                    disabled: saving,
                    onChange: value => config.update('outingCleanupEnabled', value),
                  }),
                  h(Toggle, {
                    label: '22:45 可查看目录记录',
                    hint: '由 TA 自己读当天文件和对话，写一份目录出门记录，供回顾使用。',
                    checked: Boolean(draft.jurisdictionOutingEnabled),
                    disabled: saving,
                    onChange: value => config.update('jurisdictionOutingEnabled', value),
                  }),
                  h(Field, { label: '目录查看时间', hint: '24 小时制，例如 22:45。' },
                    textInput('jurisdictionOutingTime', '22:45'))),
                h(Card, { title: '主动消息' },
                  h(Toggle, {
                    label: '启用主动消息',
                    hint: '默认关闭。开启后只在活跃时段、inbox 非空时创建 life 会话。',
                    checked: Boolean(draft.heartbeatEnabled),
                    disabled: saving,
                    onChange: value => config.update('heartbeatEnabled', value),
                  }),
                  h(Field, { label: '活跃开始' }, textInput('heartbeatActiveStart', '08:00')),
                  h(Field, { label: '活跃结束' }, textInput('heartbeatActiveEnd', '23:00'))),
                h(Card, { title: '可查看的目录', description: 'TA 可以只读访问的目录；留空表示不查看任何目录。' },
                  h(Field, { label: '目录列表', hint: '每行一个根目录，例如 ~/project；不能填 / 或 ~；留空表示不查看。' },
                    h('textarea', {
                      className: 'ta-textarea',
                      rows: 4,
                      placeholder: '~/project',
                      value: config.jurisdictionText,
                      disabled: saving,
                      onChange: event => config.setJurisdictionText(event.target.value),
                    }))),
                h(Card, { title: '时区' },
                  h(Field, {
                    label: 'IANA 时区',
                    hint: `留空跟随系统（当前 ${(status && (status.systemTimezone || status.timezone)) || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'}）。影响每天什么时候回顾，以及日记/出门记到哪一天。`,
                  }, textInput('timezone', ''))),
                h(Card, { title: '表情频率' },
                  h(Field, { label: '两次表情的最小间隔（分钟）', hint: '0–1440。' },
                    numberInput('stickerMinGapMinutes', 0, 1440)),
                  h(Field, { label: '每个会话每天最多几个表情', hint: '1–100。' },
                    numberInput('stickerMaxPerDay', 1, 100))),
                h('div', { className: 'ta-actions' },
                  h(ActionButton, {
                    variant: 'primary',
                    disabled: saving || !dirty,
                    busy: saving,
                    onClick: saveAdvanced,
                  }, saving ? '保存中…' : '保存配置'),
                  h(ActionButton, { disabled: saving || !dirty, onClick: config.resetAll }, '还原修改'),
                  h(ActionButton, { variant: 'ghost', disabled: saving, onClick: restoreDefaults }, '恢复默认值'),
                  h('span', {
                    className: 'ta-muted ta-actions-end',
                    role: 'status',
                    'aria-live': 'polite',
                  }, config.message || (dirty ? '有未保存修改' : '已保存'))),
                config.error ? h(Notice, { tone: 'error' }, config.error) : null)
            : null)
      }

      // ===== 10. 插件入口 / 注册 =====

      // --- 宿主服务（仅在 apply 内使用） ---

      function configuredHome() {
        try {
          const value = configForms?.get('dsh-ta')?.getSnapshot?.().value
          return typeof value?.taHome === 'string' && value.taHome ? value.taHome : ''
        } catch {
          return ''
        }
      }

      function workspaceItems() {
        try {
          const items = workspaces?.list?.getSnapshot?.().items
          return Array.isArray(items) ? items : []
        } catch {
          return []
        }
      }

      function findWorkspace(home) {
        const target = String(home == null ? '' : home)
        const suffix = target.replace(/^~\/?/, '').replace(/\/+$/, '')
        return workspaceItems().find(item => item && (
          item.path === target
          || (suffix && typeof item.path === 'string' && item.path.endsWith(`/${suffix}`))
        ))
      }

      async function openTaWorkspace(home) {
        if (!uiWorkspace || !workspaces) throw new Error('会话服务未就绪')
        const value = typeof home === 'string' && home.trim() ? home.trim() : configuredHome()
        let workspace = findWorkspace(value)
        // 新家可能还没有注册为 DSH 工作区；注册的是已有路径，不创建文件。
        if (!workspace && typeof workspaces.create === 'function') {
          if (value.startsWith('~')) {
            throw new Error(`工作区路径尚未展开（${value}）。请刷新页面后重试，或手动注册绝对路径。`)
          }
          workspace = await workspaces.create({ path: value })
        }
        if (!workspace) throw new Error(`没有找到 ${value} 工作区，请先把它注册为工作区`)
        const workspaceId = workspace.workspaceId ?? workspace.id
        if (!workspaceId) throw new Error(`工作区 ${value} 缺少 id`)
        await uiWorkspace.openWorkspace(workspaceId, undefined, { agentPreset: 'ta' })
        return workspace
      }

      // --- Slot 视图 ---

      function TaStickerCard({ block, phase }) {
        const text = Array.isArray(block?.content)
          ? block.content.find(part => part?.type === 'text')?.text
          : undefined
        let value
        try {
          const marker = typeof text === 'string' ? text.indexOf('STICKER:') : -1
          value = marker >= 0 ? JSON.parse(text.slice(marker + 'STICKER:'.length)) : undefined
        } catch {
          value = undefined
        }
        if (phase === 'preparing' || phase === 'start') {
          return h('span', { style: { fontSize: 12, opacity: 0.65 } }, '正在准备表情…')
        }
        if (block?.isError) {
          return h('span', {
            role: 'alert',
            style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, inherit)' },
          }, block?.error?.message || '表情发送失败')
        }
        return h('span', { style: { fontSize: 12, opacity: 0.7 } },
          value?.text ? `表情已发送 · ${value.text}` : '表情已发送')
      }

      function TaEntry({ wide }) {
        const alive = useAlive()
        const [busy, setBusy] = React.useState(false)
        const [error, setError] = React.useState('')
        const busyRef = React.useRef(false)

        async function openTa() {
          if (busyRef.current) return
          if (!uiWorkspace || !workspaces) {
            setError('会话服务未就绪')
            return
          }
          busyRef.current = true
          setBusy(true)
          setError('')
          try {
            let initialized
            let home = configuredHome()
            try {
              const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(5000) : undefined
              const status = await requestJson('/status', { signal })
              initialized = status && status.initialized
              // /status 返回 Host 展开后的绝对路径；Workspace 注册不接受 ~。
              if (status && typeof status.home === 'string' && status.home) home = status.home
            } catch {
              /* 状态接口暂时不可用时继续按工作区查找 */
            }
            if (initialized === false) {
              const message = 'TA 还没有家：请先打开 设置 → TA 的家 完成初始化'
              if (alive.current) setError(message)
              return
            }
            await openTaWorkspace(home)
          } catch (cause) {
            if (alive.current && !(cause && cause.cancelled)) setError(errorMessage(cause))
          } finally {
            busyRef.current = false
            if (alive.current) setBusy(false)
          }
        }

        return h('button', {
          type: 'button',
          title: error || '去找Ta',
          'aria-label': '去找Ta',
          disabled: busy,
          onClick: openTa,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            height: 30,
            width: wide ? 'auto' : 30,
            padding: wide ? '0 9px' : 0,
            border: '1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1, transparent))',
            borderRadius: 8,
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: 12,
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
          },
        },
        h('span', { 'aria-hidden': true, style: { fontSize: 14, lineHeight: 1 } }, '✦'),
        wide ? h('span', null, error || '去找Ta') : null)
      }

      function TaIcon({ size = 16 }) {
        return h('svg', {
          'aria-hidden': true,
          focusable: 'false',
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          style: { display: 'block', flex: 'none' },
        },
        h('path', {
          // 房子只描边，视觉重量更接近其他导航图标。
          d: 'M2.1 7.15 8 2.2l5.9 4.95M3.45 6.65v7.15h9.1V6.65M6.7 13.8v-3.7h2.6v3.7',
          vectorEffect: 'non-scaling-stroke',
        }),
        h('path', {
          // 右上角实心曲线星，底端轻触屋顶；16px 下约 5.6px，参考设置里的技能图标。
          d: 'M12.4 0.3C12.65 1.85 13.45 2.65 15.2 3.1C13.45 3.55 12.65 4.35 12.4 5.9C12.15 4.35 11.35 3.55 9.6 3.1C11.35 2.65 12.15 1.85 12.4 0.3Z',
          fill: 'currentColor',
          stroke: 'none',
        }))
      }

      // --- 设置面板 ---

      function TaSettings(props) {
        const { call, alive } = useApi()
        const [statusState, reloadStatus] = useResource('/status', call, alive)
        const [personaState, reloadPersona] = useResource('/persona', call, alive)
        const [integrationsState, reloadIntegrations] = useResource('/integrations', call, alive)
        const [tab, setTab] = React.useState('config')
        const [advancedConfigDirty, setAdvancedConfigDirty] = React.useState(false)
        const [reviewPromptsDirty, setReviewPromptsDirty] = React.useState(false)
        const [outingPromptsDirty, setOutingPromptsDirty] = React.useState(false)
        const [taskCenterDirty, setTaskCenterDirty] = React.useState(false)
        const [operationBusy, setOperationBusy] = React.useState(false)
        const [dirtyMap, setDirtyMap] = React.useState({ soul: false })
        const configTabForm = useConfigForm(configForms)
        const advancedConfig = useConfigForm(configForms)

        const refreshAll = React.useCallback(() => {
          void reloadStatus()
          void reloadPersona()
          void reloadIntegrations()
        }, [reloadStatus, reloadPersona, reloadIntegrations])

        const refreshConnections = React.useCallback(async () => {
          await Promise.allSettled([reloadStatus(), reloadIntegrations()])
        }, [reloadStatus, reloadIntegrations])

        const refreshStatus = React.useCallback(() => {
          void reloadStatus()
        }, [reloadStatus])

        const handlePersonaDirty = React.useCallback((field, dirty) => {
          setDirtyMap(previous => previous[field] === dirty ? previous : { ...previous, [field]: dirty })
        }, [])

        const handlePersonaSaved = React.useCallback(() => {
          void reloadStatus()
        }, [reloadStatus])

        // 已有 TA 缺 .ta-home 标记时自动补写一次；失败忽略，不阻塞页面。
        const markerFixRef = React.useRef('')
        React.useEffect(() => {
          const data = statusState.data
          if (statusState.phase !== 'ready' || !data || !data.initialized || data.homeMarked !== false) return
          const home = String(data.home || '')
          if (!home || markerFixRef.current === home) return
          markerFixRef.current = home
          call('/home/init', { method: 'POST', body: { path: home }, timeoutMs: 30000 })
            .then(() => {
              if (alive.current) refreshAll()
            })
            .catch(() => {
              /* 补标记失败不阻塞：下次打开设置会再试 */
            })
        }, [statusState.phase, statusState.data, call, alive, refreshAll])

        const status = statusState.data
        const lifecycleBusy = Boolean(status && status.lifecycle === 'reincarnating')
        const blocked = operationBusy || lifecycleBusy
        const personaDirty = Boolean(dirtyMap.soul)
        const advancedDirty = advancedConfigDirty || reviewPromptsDirty || outingPromptsDirty || taskCenterDirty

        function changeTab(next) {
          if (tab === 'advanced' && next !== 'advanced' && advancedDirty
            && !window.confirm('高级页有未保存修改，切换后不会保留。继续？')) {
            return
          }
          configTabForm.clearNotices()
          advancedConfig.clearNotices()
          setTab(next)
        }

        return h('div', { className: 'ta-root' },
          h('style', { 'data-dsh-ta-ui': '' }, TA_CSS),
          h(SegmentedTabs, {
            items: TAB_ITEMS,
            value: tab,
            onChange: changeTab,
            label: 'TA 设置分区',
          }),
          statusState.error && status
            ? h(Notice, {
                tone: 'warn',
                action: h(ActionButton, { onClick: () => { void reloadStatus() } }, '刷新状态'),
              }, `状态刷新失败：${statusState.error}。页面显示的是上次读取的数据。`)
            : null,
          h(Panel, { id: 'ta-panel-config', labelledBy: 'ta-tab-config', active: tab === 'config' },
            h(ConfigPage, {
              status,
              statusState,
              integrations: integrationsState.data,
              integrationsState,
              call,
              alive,
              refreshAll,
              refreshConnections,
              config: configTabForm,
              blocked,
              personaDirty,
              onBusyChange: setOperationBusy,
              onRetryStatus: () => { void reloadStatus() },
            })),
          h(Panel, { id: 'ta-panel-persona', labelledBy: 'ta-tab-persona', active: tab === 'persona' },
            h(PersonaPage, {
              status,
              statusState,
              resource: personaState,
              reload: reloadPersona,
              call,
              alive,
              blocked,
              onDirtyChange: handlePersonaDirty,
              onSaved: handlePersonaSaved,
              onRetryStatus: () => { void reloadStatus() },
            })),
          h(Panel, { id: 'ta-panel-status', labelledBy: 'ta-tab-status', active: tab === 'status' },
            h(StatusPage, {
              status,
              statusState,
              integrations: integrationsState.data,
              active: tab === 'status',
              config: advancedConfig,
              call,
              alive,
              blocked,
              onRetry: () => { void reloadStatus() },
              onRefresh: refreshStatus,
            })),
          h(Panel, { id: 'ta-panel-advanced', labelledBy: 'ta-tab-advanced', active: tab === 'advanced' },
            h(AdvancedPage, {
              config: advancedConfig,
              status,
              call,
              alive,
              onDirtyChange: setAdvancedConfigDirty,
              promptDirty: reviewPromptsDirty || outingPromptsDirty || taskCenterDirty,
              onReviewPromptsDirty: setReviewPromptsDirty,
              onOutingPromptsDirty: setOutingPromptsDirty,
              onTaskCenterDirty: setTaskCenterDirty,
            })))
      }

      // --- Slot 注册 ---

      ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
        name: 'tool.call.toolview',
        key: 'ta_sticker',
      }, TaStickerCard))

      ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
        name: 'sidebar.footer.action',
        id: 'dsh-ta-entry',
        order: 20,
        label: '去找Ta',
      }, TaEntry))

      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'dsh-ta',
        order: 30,
        label: () => 'TA 的家',
      }, TaSettings))

      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon',
        id: 'dsh-ta',
        order: 30,
        label: () => 'TA 的家',
      }, TaIcon))
    }

    // 插件入口：inject 声明依赖的宿主服务，apply 负责注册槽位。
    return {
      inject: ['slots', 'conversation', 'uiWorkspace', 'workspaces', 'configForms'],
      apply,
    }
  },
})
