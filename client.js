/**
 * dsh-ta 设置页 client 半边（0.3.0）。
 *
 * 单页可滚动面板，顺序固定：
 *   TA 状态 → TA 的家 → TA 是谁 → 关于你 → 连接 → TA 写的东西 → 完成设置
 * 高级配置（configForms）与花销卡固定在完成设置之后。
 *
 * 约束：
 * - 只使用主题 token；不 import 任何 DSH Client 包
 * - React 由模块表提供，不用 JSX
 * - 普通设置不显示、不提交 taHome
 */
window.__ModuleLoader__.load({
  id: 'dsh-ta',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const API_ROOT = '/api/dsh-ta'
    const DEFAULT_HOME_PATH = '~/TATA/home'
    const REQUEST_TIMEOUT_MS = 8000
    const PERSONA_MAX_CHARS = 5000
    const DEFAULT_PERSONA_BUDGETS = { soul: 2000, user: 4000 }

    const ADVANCED_DEFAULTS = {
      remeEndpoint: 'http://127.0.0.1:2333',
      remeDataDir: '',
      jurisdictions: ['~/dsh'],
      captureEnabled: true,
      captureInterval: 5,
      heartbeatEnabled: false,
      heartbeatActiveStart: '08:00',
      heartbeatActiveEnd: '23:00',
      dreamEnabled: true,
      outingCleanupEnabled: true,
      jurisdictionOutingEnabled: true,
      jurisdictionOutingTime: '22:45',
      timezone: 'Asia/Shanghai',
      stickerMinGapMinutes: 30,
      stickerMaxPerDay: 12,
    }

    // 明确排除 taHome：家路径只走初始化 / 转生 / 销毁，普通设置不显示也不提交。
    const ADVANCED_FIELDS = [
      'remeEndpoint',
      'remeDataDir',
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
      'timezone',
      'stickerMinGapMinutes',
      'stickerMaxPerDay',
    ]

    /* ------------------------------------------------------------------ *
     * 请求层
     * ------------------------------------------------------------------ */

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
          (payload && payload.error && payload.error.message) || '设置接口不可用，请确认 Host 端 dsh-ta 版本',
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

    /* ------------------------------------------------------------------ *
     * Hooks
     * ------------------------------------------------------------------ */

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

    /* ------------------------------------------------------------------ *
     * 样式（只使用 --dsw-alias-* 主题 token）
     * ------------------------------------------------------------------ */

    const styles = {
      page: {
        display: 'grid',
        gap: 14,
        maxWidth: 820,
        padding: '8px 4px 40px',
        color: 'inherit',
      },
      pageHeader: { marginBottom: 2 },
      pageTitle: { margin: '0 0 5px', fontSize: 18, fontWeight: 700, lineHeight: 1.35 },
      pageIntro: {
        margin: 0,
        fontSize: 12,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-label-secondary, inherit)',
      },
      section: {
        padding: '15px 16px',
        border: '1px solid var(--dsw-alias-border-l2, transparent)',
        borderRadius: 10,
        background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, transparent))',
      },
      sectionTitle: { margin: 0, fontSize: 14, fontWeight: 700, letterSpacing: '.01em' },
      sectionDescription: {
        margin: '5px 0 0',
        fontSize: 12,
        lineHeight: 1.55,
        color: 'var(--dsw-alias-label-secondary, inherit)',
      },
      sectionBody: { display: 'grid', gap: 10, marginTop: 12 },
      field: { display: 'grid', gap: 5 },
      fieldLabel: { fontSize: 13, fontWeight: 600 },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '7px 9px',
        border: '1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1, transparent))',
        borderRadius: 7,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
        color: 'inherit',
        font: 'inherit',
        fontSize: 13,
      },
      hint: {
        margin: 0,
        fontSize: 11,
        lineHeight: 1.55,
        color: 'var(--dsw-alias-label-tertiary, inherit)',
      },
      muted: { fontSize: 12, lineHeight: 1.55, color: 'var(--dsw-alias-label-secondary, inherit)' },
      bodyText: { margin: 0, fontSize: 12, lineHeight: 1.6 },
      actionRow: { display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' },
      counterRow: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 11 },
      warnText: { color: 'var(--dsw-alias-state-warn-primary, inherit)', fontSize: 11, lineHeight: 1.5 },
      dangerText: { color: 'var(--dsw-alias-state-error-primary, inherit)', fontSize: 11, lineHeight: 1.5 },
      okText: { color: 'var(--dsw-alias-state-success-primary, inherit)', fontSize: 11 },
      errorBox: {
        padding: '9px 11px',
        border: '1px solid var(--dsw-alias-state-error-secondary, var(--dsw-alias-border-l2, transparent))',
        borderRadius: 8,
        color: 'var(--dsw-alias-state-error-primary, inherit)',
        fontSize: 12,
        lineHeight: 1.55,
      },
      warnBox: {
        padding: '9px 11px',
        border: '1px solid var(--dsw-alias-state-warn-secondary, var(--dsw-alias-border-l2, transparent))',
        borderRadius: 8,
        color: 'var(--dsw-alias-state-warn-primary, inherit)',
        fontSize: 12,
        lineHeight: 1.55,
      },
      successBox: {
        padding: '9px 11px',
        border: '1px solid var(--dsw-alias-state-success-secondary, var(--dsw-alias-border-l2, transparent))',
        borderRadius: 8,
        color: 'var(--dsw-alias-state-success-primary, inherit)',
        fontSize: 12,
        lineHeight: 1.55,
      },
      infoBox: {
        padding: '9px 11px',
        border: '1px solid var(--dsw-alias-border-l2, transparent)',
        borderRadius: 8,
        color: 'var(--dsw-alias-label-secondary, inherit)',
        fontSize: 12,
        lineHeight: 1.55,
      },
      badgeBase: {
        display: 'inline-flex',
        alignItems: 'center',
        padding: '2px 9px',
        borderRadius: 999,
        border: '1px solid',
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
        fontSize: 12,
        fontWeight: 600,
        lineHeight: 1.6,
        whiteSpace: 'nowrap',
      },
      statusHeader: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      factGrid: { display: 'grid', gap: 7, margin: 0 },
      factRow: { display: 'grid', gridTemplateColumns: '64px minmax(0, 1fr)', gap: 10, margin: 0, alignItems: 'baseline' },
      factLabel: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary, inherit)' },
      factValue: { margin: 0, fontSize: 12, lineHeight: 1.55, overflowWrap: 'anywhere' },
      lockButton: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
        width: '100%',
        boxSizing: 'border-box',
        padding: '9px 11px',
        border: '1px solid var(--dsw-alias-border-l2, transparent)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
        color: 'inherit',
        font: 'inherit',
        textAlign: 'left',
        cursor: 'pointer',
      },
      lockIcon: { fontSize: 14, lineHeight: 1 },
      lockPath: { fontSize: 12.5, overflowWrap: 'anywhere', flex: '1 1 220px' },
      lockAction: {
        marginLeft: 'auto',
        fontSize: 12,
        color: 'var(--dsw-alias-brand-text, var(--dsw-alias-brand-primary, inherit))',
      },
      lifecyclePanel: {
        display: 'grid',
        gap: 10,
        marginTop: 2,
        paddingTop: 12,
        borderTop: '1px solid var(--dsw-alias-border-l2, transparent)',
      },
      subTitle: { margin: 0, fontSize: 13, fontWeight: 600 },
      progressBox: { display: 'grid', gap: 6, padding: '10px 12px', border: '1px solid var(--dsw-alias-border-l2, transparent)', borderRadius: 8 },
      progress: { width: '100%', height: 6, accentColor: 'var(--dsw-alias-brand-primary, currentColor)' },
      radioRow: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 9, alignItems: 'start', padding: '5px 0', cursor: 'pointer' },
      radioLabel: { display: 'block', fontSize: 12.5, fontWeight: 600, marginBottom: 2 },
      memoryConfirmBox: { display: 'grid', gap: 8, padding: '10px 12px', marginTop: 4, border: '1px solid var(--dsw-alias-border-l2, transparent)', borderRadius: 8 },
      dangerBox: {
        marginTop: 4,
        padding: '9px 11px',
        border: '1px solid var(--dsw-alias-state-error-secondary, var(--dsw-alias-border-l2, transparent))',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
        display: 'grid',
        gap: 8,
      },
      dangerSummary: {
        cursor: 'pointer',
        fontSize: 12,
        fontWeight: 600,
        color: 'var(--dsw-alias-state-error-primary, inherit)',
      },
      list: { margin: 0, paddingLeft: 18, fontSize: 12, lineHeight: 1.6 },
      previewBox: {
        display: 'grid',
        gap: 8,
        padding: '10px 11px',
        border: '1px solid var(--dsw-alias-border-l2, transparent)',
        borderRadius: 8,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
      },
      previewText: {
        margin: 0,
        maxHeight: 260,
        overflow: 'auto',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontSize: 12,
        lineHeight: 1.55,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        color: 'inherit',
      },
      connectionGrid: {
        display: 'grid',
        gap: 10,
        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
      },
      connectionCard: {
        display: 'grid',
        gap: 8,
        alignContent: 'start',
        padding: '10px 11px',
        border: '1px solid var(--dsw-alias-border-l2, transparent)',
        borderRadius: 8,
      },
      connectionHead: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        flexWrap: 'wrap',
      },
      accountList: { margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 },
      accountItem: {
        display: 'grid',
        gap: 4,
        padding: '8px 9px',
        border: '1px solid var(--dsw-alias-border-l1, transparent)',
        borderRadius: 7,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
      },
      accountHead: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 },
      reasonList: {
        margin: 0,
        paddingLeft: 16,
        fontSize: 11,
        lineHeight: 1.6,
        color: 'var(--dsw-alias-state-warn-primary, inherit)',
      },
      details: {
        padding: '13px 15px',
        border: '1px solid var(--dsw-alias-border-l2, transparent)',
        borderRadius: 10,
        background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, transparent))',
      },
      detailsSummary: { cursor: 'pointer', fontSize: 13, fontWeight: 700 },
      detailsBody: { display: 'grid', gap: 10, marginTop: 12 },
      completeBox: {
        display: 'grid',
        gap: 9,
        marginTop: 2,
        padding: '11px 12px',
        border: '1px solid var(--dsw-alias-state-success-secondary, var(--dsw-alias-border-l2, transparent))',
        borderRadius: 9,
        background: 'var(--dsw-alias-bg-layer-1, transparent)',
      },
    }

    const TONE_TOKENS = {
      success: {
        color: 'var(--dsw-alias-state-success-primary, inherit)',
        border: 'var(--dsw-alias-state-success-secondary, var(--dsw-alias-border-l2, transparent))',
      },
      warn: {
        color: 'var(--dsw-alias-state-warn-primary, inherit)',
        border: 'var(--dsw-alias-state-warn-secondary, var(--dsw-alias-border-l2, transparent))',
      },
      error: {
        color: 'var(--dsw-alias-state-error-primary, inherit)',
        border: 'var(--dsw-alias-state-error-secondary, var(--dsw-alias-border-l2, transparent))',
      },
      business: {
        color: 'var(--dsw-alias-state-business-primary, inherit)',
        border: 'var(--dsw-alias-border-l2, transparent)',
      },
      idle: {
        color: 'var(--dsw-alias-label-secondary, inherit)',
        border: 'var(--dsw-alias-border-l2, transparent)',
      },
    }

    function toneBadgeStyle(tone) {
      const tokens = TONE_TOKENS[tone] || TONE_TOKENS.idle
      return { ...styles.badgeBase, color: tokens.color, borderColor: tokens.border }
    }

    function variantButtonStyle(variant, disabled) {
      const base = {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '7px 14px',
        borderRadius: 7,
        font: 'inherit',
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.55 : 1,
      }
      if (variant === 'primary') {
        return {
          ...base,
          border: 0,
          background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, transparent))',
          color: 'var(--dsw-alias-label-primary-foreground, inherit)',
        }
      }
      if (variant === 'danger') {
        return {
          ...base,
          border: 0,
          background: 'var(--dsw-alias-state-error-primary, transparent)',
          color: 'var(--dsw-alias-label-on-color, inherit)',
        }
      }
      return {
        ...base,
        border: '1px solid var(--dsw-alias-border-l1, transparent)',
        background: 'transparent',
        color: 'inherit',
        fontWeight: 500,
      }
    }

    /* ------------------------------------------------------------------ *
     * 纯计算与文案
     * ------------------------------------------------------------------ */

    function parseJurisdictions(text) {
      return String(text == null ? '' : text).split(/\r?\n/).map(item => item.trim()).filter(Boolean)
    }

    function describeReme(reme) {
      if (!reme) return 'ReMe 状态未知'
      if (reme.state === 'connected') return 'ReMe 已连接'
      if (reme.state === 'error') return 'ReMe 异常'
      return 'ReMe 未连接'
    }

    function imCompatible(im) {
      if (!im) return false
      if (Array.isArray(im.accounts) && im.accounts.some(account => account && account.compatible === true)) return true
      return im.compatible === true
    }

    function describeIm(im) {
      if (!im) return 'IM 状态未知'
      if (im.installed === false) return 'IM 未安装'
      const accounts = Array.isArray(im.accounts) ? im.accounts : []
      if (imCompatible(im)) return 'IM 已连接'
      if (accounts.length > 0) return 'IM 已连接但不匹配'
      return 'IM 未连接'
    }

    function describeGenerated(generated) {
      const value = generated || {}
      const memory = value.memory ? 'MEMORY.md 已生成' : 'MEMORY.md 未生成'
      const self = value.self ? 'self/ 已生成' : 'self/ 未生成'
      const count = Number(value.diaryCount) || 0
      const latest = value.latestDiary ? `，最新 ${value.latestDiary}` : ''
      return `${memory} · ${self} · 日记 ${count} 篇${latest}`
    }

    function overallStatus(status) {
      const lifecycle = status && status.lifecycle
      if (lifecycle === 'reincarnating') {
        return { label: '转生中', tone: 'business', hint: '正在准备新的家；完成后会自动刷新。' }
      }
      if (lifecycle === 'destroying') {
        return { label: '销毁中', tone: 'error', hint: '正在删除当前 TA 的家和记忆。' }
      }
      if (!status || !status.initialized) {
        return { label: '未初始化', tone: 'idle', hint: '先创建 TA 的家，再写 SOUL 和 USER。' }
      }
      const persona = status.persona || {}
      const soulBudget = Number(persona.soulBudget) || DEFAULT_PERSONA_BUDGETS.soul
      const userBudget = Number(persona.userBudget) || DEFAULT_PERSONA_BUDGETS.user
      const overBudget = (Number(persona.soulChars) || 0) > soulBudget
        || (Number(persona.userChars) || 0) > userBudget
      const problems = []
      if (status.writable === false) problems.push('TA 的家当前不可写')
      if (overBudget) problems.push('人设超出预算，超出部分不会被注入')
      if (problems.length > 0) {
        return { label: '需要处理', tone: 'error', hint: `${problems.join('；')}。` }
      }
      const gaps = []
      if (!status.reme || status.reme.state !== 'connected') gaps.push(describeReme(status.reme))
      if (!imCompatible(status.im)) gaps.push(describeIm(status.im))
      if (gaps.length > 0) {
        return { label: '降级可用', tone: 'warn', hint: `${gaps.join('；')}。补上后体验更完整，不影响现在使用。` }
      }
      return { label: '可用', tone: 'success', hint: '家和人设都正常。' }
    }

    function buildPersonaPreview(draft, budgets) {
      const section = (title, text, budget) => {
        const content = String(text == null ? '' : text).trim()
        if (!content) return `${title}\n（空：实际不会注入这一节）`
        if (content.length > budget) {
          return `${title}\n${content.slice(0, budget)}\n…（超出预算的 ${content.length - budget} 字在注入时被截断）`
        }
        return `${title}\n${content}`
      }
      return [
        section('# 你是谁', draft.soul, budgets.soul),
        '',
        section('# 关于Ta', draft.user, budgets.user),
      ].join('\n')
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
      if (im.installed === false) {
        return '还没有安装 IM Connect。安装后，在 IM Connect 新建一个工作目录为这个家的飞书私聊会话。'
      }
      if (imCompatible(im)) return '已经有一个兼容的私聊会话，可以在 IM 里直接找 TA。'
      if (accounts.length === 0) {
        return '在 IM Connect 新建一个工作目录为这个家的飞书私聊会话。也可以先打开 IM 设置检查账号。'
      }
      return '当前会话还没有指向这个家：在 IM Connect 新建一个工作目录为这个家的飞书私聊会话；或者打开 IM 设置检查现有会话。'
    }

    return {
      inject: ['slots', 'conversation', 'uiWorkspace', 'workspaces', 'configForms'],
      apply(ctx) {
        const uiWorkspace = ctx.uiWorkspace || ctx.get('uiWorkspace')
        const workspaces = ctx.workspaces || ctx.get('workspaces')
        const configForms = ctx.configForms || ctx.get('configForms')

        function configuredHome() {
          try {
            const value = configForms?.get('dsh-ta')?.getSnapshot?.().value
            return typeof value?.taHome === 'string' && value.taHome ? value.taHome : DEFAULT_HOME_PATH
          } catch {
            return DEFAULT_HOME_PATH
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
            workspace = await workspaces.create({ path: value })
          }
          if (!workspace) throw new Error(`没有找到 ${value} 工作区，请先把它注册为工作区`)
          const workspaceId = workspace.workspaceId ?? workspace.id
          if (!workspaceId) throw new Error(`工作区 ${value} 缺少 id`)
          await uiWorkspace.openWorkspace(workspaceId, undefined, { agentPreset: 'ta' })
          return workspace
        }

        /* -------------------------------------------------------------- *
         * 基础组件
         * -------------------------------------------------------------- */

        function ActionButton({ variant = 'secondary', busy = false, disabled = false, children, style, ...rest }) {
          const blocked = Boolean(disabled || busy)
          return h('button', {
            type: 'button',
            ...rest,
            disabled: blocked,
            style: { ...variantButtonStyle(variant, blocked), ...style },
          }, children)
        }

        function Section({ title, description, children }) {
          return h('section', { style: styles.section },
            h('div', null,
              h('h3', { style: styles.sectionTitle }, title),
              description ? h('p', { style: styles.sectionDescription }, description) : null),
            h('div', { style: styles.sectionBody }, children))
        }

        function Field({ label, hint, children }) {
          return h('label', { style: styles.field },
            h('span', { style: styles.fieldLabel }, label),
            children,
            hint ? h('span', { style: styles.hint }, hint) : null)
        }

        function Toggle({ label, hint, checked, disabled, onChange }) {
          return h('label', {
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: 9,
              cursor: disabled ? 'default' : 'pointer',
              opacity: disabled ? 0.55 : 1,
            },
          },
          h('input', {
            type: 'checkbox',
            checked: Boolean(checked),
            disabled,
            onChange: event => onChange(event.target.checked),
            style: { marginTop: 2, accentColor: 'var(--dsw-alias-brand-primary, currentColor)' },
          }),
          h('span', null,
            h('span', { style: { display: 'block', fontSize: 13, fontWeight: 600 } }, label),
            hint ? h('span', {
              style: { display: 'block', marginTop: 2, fontSize: 11, lineHeight: 1.45, color: 'var(--dsw-alias-label-tertiary, inherit)' },
            }, hint) : null))
        }

        function MessageBox({ tone = 'error', action, children }) {
          const toneMap = {
            error: styles.errorBox,
            warn: styles.warnBox,
            success: styles.successBox,
            info: styles.infoBox,
          }
          const base = toneMap[tone] || styles.infoBox
          return h('div', {
            role: tone === 'error' ? 'alert' : 'status',
            'aria-live': 'polite',
            style: {
              ...base,
              display: 'grid',
              gridTemplateColumns: action ? 'minmax(0, 1fr) auto' : 'minmax(0, 1fr)',
              alignItems: 'center',
              gap: 8,
            },
          },
          h('div', { style: { minWidth: 0 } }, children),
          action || null)
        }

        function Fact({ label, value }) {
          return h('div', { style: styles.factRow },
            h('dt', { style: styles.factLabel }, label),
            h('dd', { style: styles.factValue }, value))
        }

        /* -------------------------------------------------------------- *
         * TA 状态
         * -------------------------------------------------------------- */

        function StatusCard({ status }) {
          const overall = overallStatus(status)
          const persona = status.persona || {}
          const soulBudget = Number(persona.soulBudget) || DEFAULT_PERSONA_BUDGETS.soul
          const userBudget = Number(persona.userBudget) || DEFAULT_PERSONA_BUDGETS.user
          const soulChars = Number(persona.soulChars) || 0
          const userChars = Number(persona.userChars) || 0
          return h(Section, {
            title: 'TA 状态',
            description: '当前 TA 的整体情况。本地档案（人格、日记、文件）和长期记忆（ReMe）是两件不同的事。',
          },
          h('div', { style: styles.statusHeader },
            h('span', { style: toneBadgeStyle(overall.tone) }, overall.label),
          h('span', { style: styles.muted }, overall.hint)),
          h('dl', { style: styles.factGrid },
            h(Fact, {
              label: '本地档案',
              value: (status.existing || status.initialized) && status.home ? `🔒 ${status.home}` : '尚未创建',
            }),
            h(Fact, { label: '人设', value: `SOUL ${soulChars} / ${soulBudget} 字 · USER ${userChars} / ${userBudget} 字` }),
            h(Fact, { label: '生成物', value: describeGenerated(status.generated) }),
            h(Fact, { label: '连接', value: `${describeReme(status.reme)} · ${describeIm(status.im)}` })))
        }

        function StatusPlaceholder({ state, onRetry, configForms }) {
          if (state.phase === 'loading') {
            return h(Section, {
              title: 'TA 状态',
              description: '正在读取 TA 的状态、人设和连接情况。',
            },
            h('p', { role: 'status', 'aria-busy': 'true', style: styles.muted }, '正在读取…'))
          }
          const unavailable = state.phase === 'unavailable'
          return h(React.Fragment, null,
            h(Section, {
              title: 'TA 状态',
              description: unavailable ? '设置接口不可用。' : '状态读取失败。',
            },
            h(MessageBox, {
              tone: unavailable ? 'warn' : 'error',
              action: h(ActionButton, { onClick: onRetry }, '重试'),
            },
            unavailable
              ? '设置接口不可用：Host 端可能还是旧版本，或 dsh-ta 没有挂载设置路由。升级 dsh-ta 并重启 DSH 后刷新页面。'
              : `状态读取失败：${state.error || '网络异常'}。请检查网络或 Host 服务后重试。`)),
            h(UsageCard),
            h(AdvancedSettings, { configForms }))
        }

        /* -------------------------------------------------------------- *
         * TA 的家 + 生命周期
         * -------------------------------------------------------------- */

        function HomeSection({
          status, integrationsState, call, alive, refreshAll, blocked = false, personaDirty = false, onBusyChange,
        }) {
          const [homePath, setHomePath] = React.useState(DEFAULT_HOME_PATH)
          const [creating, setCreating] = React.useState(false)
          const creatingRef = React.useRef(false)
          const [error, setError] = React.useState('')
          const [notice, setNotice] = React.useState('')
          const [warnings, setWarnings] = React.useState([])
          const [adoptPending, setAdoptPending] = React.useState('')
          const [showLifecycle, setShowLifecycle] = React.useState(false)
          const initialized = Boolean(status && status.initialized)
          // existing 表示目录已经创建；即使人设还是空的，路径也已经锁定。
          const hasHome = Boolean(status && (status.existing || status.initialized))

          function warningList() {
            return warnings.length > 0
              ? h(MessageBox, { tone: 'warn' }, `部分操作需要留意：${warnings.join('；')}`)
              : null
          }

          async function createHome(confirmAdopt = false) {
            if (creatingRef.current || blocked) return
            const path = String(homePath || '').trim()
            if (!path) {
              setError('请填写 TA 家的路径')
              return
            }
            creatingRef.current = true
            setCreating(true)
            setError('')
            setNotice('')
            setWarnings([])
            try {
              const body = { path }
              if (confirmAdopt) body.confirmAdopt = true
              const result = await call('/home/init', { method: 'POST', body, timeoutMs: 30000 })
              if (!alive.current) return
              setAdoptPending('')
              const nextWarnings = Array.isArray(result?.warnings) ? result.warnings : []
              if (result?.adopted) nextWarnings.push('接管了已有目录；已有文件没有被覆盖')
              if (result?.repairedMarker) nextWarnings.push('修复了损坏的 .ta-home 标记，旧文件已改名保留')
              setWarnings(nextWarnings)
              setNotice('TA 的家已创建。接下来写“TA 是谁”和“关于你”。')
              refreshAll()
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
            }
          }

          function handleLifecycleDone(kind, result) {
            setShowLifecycle(false)
            setError('')
            const nextWarnings = Array.isArray(result?.warnings) ? result.warnings : []
            setWarnings(nextWarnings)
            let text = '转生完成。新的 TA 家已经就绪。'
            if (kind === 'destroy') {
              const action = result && result.reme && result.reme.action
              if (action === 'cleared') {
                text = '已删除 TA 的本地档案，并清空长期记忆。当前没有 TA 的家，可以重新初始化。'
              } else if (action === 'kept') {
                text = '已删除 TA 的本地档案；长期记忆保留。当前没有 TA 的家，可以重新初始化。'
              } else {
                text = '已删除 TA 的本地档案；长期记忆未能清空，请查看上面的提示。'
              }
            }
            setNotice(text)
            refreshAll()
          }

          if (!initialized && hasHome) {
            return h(Section, {
              title: 'TA 的家',
              description: '这里是 TA 的人格、日记和本地文件，位置已经锁定。还差人设，填好后就可以完成设置。',
            },
            h('div', { style: { ...styles.lockButton, cursor: 'default' } },
              h('span', { style: styles.lockIcon, 'aria-hidden': true }, '🔒'),
              h('span', { style: styles.lockPath }, status.home || '（未知路径）'),
              h('span', { style: styles.muted }, '家已创建')),
            h(MessageBox, { tone: 'info' },
              'TA 的家已经创建。请在下面填写「TA 是谁」和「关于你」；两节都非空后即可完成设置。'),
            warningList(),
            notice ? h(MessageBox, { tone: 'success' }, notice) : null)
          }

          if (!initialized) {
            const lifecycle = status && status.lifecycle
            return h(Section, {
              title: 'TA 的家',
              description: 'TA 需要一个本地住处来保存人格、日记和文件。长期记忆不在这里，而在 ReMe。第一次创建后路径会锁定。',
            },
            lifecycle === 'destroying'
              ? h(MessageBox, { tone: 'warn' }, 'TA 正在销毁中，完成后会自动刷新。')
              : null,
            status && status.existing
              ? h(MessageBox, { tone: 'info' }, '检测到这个位置已有内容。创建时不会覆盖已有的 SOUL.md、USER.md 和其他文件。')
              : null,
            h(Field, { label: '家的位置', hint: '默认 ~/TATA/home。创建后锁定；之后只能通过转生或高级销毁更换。' },
              h('input', {
                style: styles.input,
                value: homePath,
                placeholder: DEFAULT_HOME_PATH,
                disabled: creating || blocked,
                onChange: event => {
                  setHomePath(event.target.value)
                  setError('')
                  setNotice('')
                  setAdoptPending('')
                },
              })),
            h('div', { style: styles.actionRow },
              h(ActionButton, { variant: 'primary', busy: creating, disabled: blocked, onClick: () => createHome(false) },
                creating ? '正在创建…' : '创建 TA 的家')),
            adoptPending
              ? h(MessageBox, {
                  tone: 'warn',
                  action: h(ActionButton, {
                    variant: 'primary',
                    busy: creating,
                    onClick: () => createHome(true),
                  }, creating ? '接管中…' : '确认接管'),
                },
                '这个目录已有内容。继续只会补写 .ta-home 和缺失的模板/目录，不会覆盖已有文件；确认后才创建。')
              : null,
            warningList(),
            error ? h(MessageBox, { tone: 'error' }, error) : null,
            notice ? h(MessageBox, { tone: 'success' }, notice) : null)
          }

          return h(Section, {
            title: 'TA 的家',
            description: '这里是 TA 的人格、日记和本地文件，位置已经锁定。更换只能通过转生；删除本地档案是不可恢复的高级操作。',
          },
          h('button', {
            type: 'button',
            style: styles.lockButton,
            'aria-expanded': showLifecycle,
            onClick: () => setShowLifecycle(value => !value),
          },
          h('span', { style: styles.lockIcon, 'aria-hidden': true }, '🔒'),
          h('span', { style: styles.lockPath }, status.home || '（未知路径）'),
          h('span', { style: styles.muted }, '家已锁定'),
          h('span', { style: styles.lockAction }, showLifecycle ? '收起' : '管理')),
          h('p', { style: styles.hint }, '点击路径可以查看转生和高级销毁。这里不会出现普通路径编辑框。'),
          showLifecycle
            ? h(LifecyclePanel, {
                status,
                integrationsState,
                call,
                alive,
                onDone: handleLifecycleDone,
                blocked,
                personaDirty,
                onBusyChange,
              })
            : null,
          warningList(),
          notice ? h(MessageBox, { tone: 'success' }, notice) : null)
        }

        function LifecyclePanel({
          status, integrationsState, call, alive, onDone,
          blocked: hostBlocked = false, personaDirty = false, onBusyChange,
        }) {
          const [newHome, setNewHome] = React.useState('')
          const [reincarnateWord, setReincarnateWord] = React.useState('')
          const [destroyWord, setDestroyWord] = React.useState('')
          const [removeMemory, setRemoveMemory] = React.useState(false)
          const [memoryWord, setMemoryWord] = React.useState('')
          const [busy, setBusy] = React.useState('')
          const busyRef = React.useRef(false)
          const [error, setError] = React.useState('')

          const lifecycle = status && status.lifecycle
          const externalBusy = lifecycle === 'reincarnating' || lifecycle === 'destroying'
          const blocked = Boolean(busy) || externalBusy || hostBlocked
          const integrations = integrationsState && integrationsState.data
          const remeDataDir = integrations && integrations.remeDataDir
          const remeConfigured = Boolean(remeDataDir && remeDataDir.configured)
          const memoryReady = !removeMemory || (remeConfigured && memoryWord.trim() === '清空记忆')
          const reincarnateReady = String(newHome).trim().length > 0
            && reincarnateWord.trim() === '转生'
            && !blocked
          const destroyReady = destroyWord.trim() === '销毁' && !blocked && memoryReady

          async function run(kind) {
            if (busyRef.current || externalBusy || hostBlocked) return
            if (personaDirty) {
              setError('人设有未保存修改：请先在上方保存或撤销，再转生/销毁。')
              return
            }
            if (kind === 'reincarnate') {
              if (!String(newHome).trim()) {
                setError('请填写新家的路径')
                return
              }
              if (reincarnateWord.trim() !== '转生') {
                setError('请输入“转生”两个字确认')
                return
              }
            } else {
              if (destroyWord.trim() !== '销毁') {
                setError('请输入“销毁”两个字确认')
                return
              }
              if (removeMemory && !remeConfigured) {
                setError('要清空长期记忆，请先在高级配置里填写 ReMe 数据目录')
                return
              }
              if (removeMemory && memoryWord.trim() !== '清空记忆') {
                setError('请输入“清空记忆”确认清空长期记忆')
                return
              }
            }
            busyRef.current = true
            setBusy(kind)
            setError('')
            if (typeof onBusyChange === 'function') onBusyChange(true)
            let result
            try {
              if (kind === 'reincarnate') {
                result = await call('/lifecycle/reincarnate', {
                  method: 'POST',
                  body: { newHome: String(newHome).trim(), confirm: '转生' },
                  timeoutMs: 120000,
                })
              } else {
                result = await call('/lifecycle/destroy', {
                  method: 'POST',
                  body: {
                    confirm: '销毁',
                    removeRemeMemory: removeMemory,
                    ...(removeMemory ? { memoryConfirm: '清空记忆' } : {}),
                  },
                  timeoutMs: 180000,
                })
              }
              if (!alive.current) return
              busyRef.current = false
              setBusy('')
              if (typeof onDone === 'function') onDone(kind, result)
            } catch (cause) {
              if (alive.current) {
                if (!(cause && cause.cancelled)) setError(errorMessage(cause))
                busyRef.current = false
                setBusy('')
              }
            } finally {
              if (typeof onBusyChange === 'function') onBusyChange(false)
            }
          }

          return h('div', {
            style: styles.lifecyclePanel,
            'aria-busy': Boolean(busy) || externalBusy,
          },
            externalBusy || busy
              ? h('div', { role: 'status', 'aria-live': 'polite', style: styles.progressBox },
                  h('progress', { style: styles.progress }),
                  h('p', { style: styles.hint },
                    busy === 'destroy' || lifecycle === 'destroying'
                      ? (removeMemory
                          ? '正在删除本地档案并清空长期记忆；ReMe 服务需要停止、重建和健康检查，请保持页面打开。'
                          : '正在删除 TA 的本地档案；长期记忆会保留。')
                      : '正在准备新的 TA 家并切换运行期；请保持页面打开。'))
              : null,
            h('h4', { style: styles.subTitle }, '转生'),
            h('p', { style: styles.bodyText },
              '转生只保留 ReMe 记忆：不会复制旧文件；旧家、旧 DSH 会话、旧 IM 聊天记录都会保留。新 TA 从空的人设、日记和状态开始。'),
            h(Field, { label: '新家的路径', hint: '必须是空目录或尚不存在的路径；不能是旧家，也不能在旧家内部。' },
              h('input', {
                style: styles.input,
                value: newHome,
                placeholder: '~/TATA/home-2',
                disabled: blocked,
                onChange: event => {
                  setNewHome(event.target.value)
                  setError('')
                },
              })),
            h(Field, { label: '输入“转生”确认' },
              h('input', {
                style: styles.input,
                value: reincarnateWord,
                placeholder: '转生',
                disabled: blocked,
                onChange: event => {
                  setReincarnateWord(event.target.value)
                  setError('')
                },
              })),
            h('div', { style: styles.actionRow },
              h(ActionButton, {
                variant: 'primary',
                disabled: !reincarnateReady,
                busy: busy === 'reincarnate',
                onClick: () => run('reincarnate'),
              }, busy === 'reincarnate' ? '正在转生…' : '转生到新家')),
            h('p', { style: styles.hint },
              '人设还有未保存修改时请先在上方保存：草稿不会带进新家。转生完成后，旧家的回顾任务会停止，新家会自动创建新的回顾任务。'),
            h('details', { style: styles.dangerBox },
              h('summary', { style: styles.dangerSummary }, '高级危险操作：删除 TA 的本地档案'),
              h('p', { style: styles.bodyText },
                '本地档案包括：人格（SOUL）、用户档案（USER）、日记、笔记、认识、出门记录、本地表情包、待发送记忆和插件状态。删除后不可恢复，默认不备份。'),
              h('ul', { style: styles.list },
                h('li', null, `本地档案位置：${status.home || '（未知路径）'}`),
                h('li', null, '本地表情 Pack、待发送记忆（outbox）和插件状态也在其中'),
                h('li', null, '旧 DSH 会话记录、旧 IM 聊天记录不会删除')),
              h('p', { style: styles.fieldLabel }, '长期记忆（ReMe）'),
              h('p', { style: styles.bodyText },
                '长期记忆不在本地档案里，由 ReMe 单独保存；销毁时你可以选择保留或清空。'),
              h('label', {
                style: styles.radioRow,
              },
              h('input', {
                type: 'radio',
                name: 'destroy-memory',
                checked: !removeMemory,
                disabled: blocked,
                onChange: () => { setRemoveMemory(false); setMemoryWord(''); setError('') },
              }),
              h('span', null,
                h('span', { style: styles.radioLabel }, '保留长期记忆'),
                h('span', { style: styles.hint }, '下次重新初始化 TA 时，ReMe 记忆仍然在。'))),
              h('label', {
                style: { ...styles.radioRow, opacity: remeConfigured ? 1 : 0.55 },
              },
              h('input', {
                type: 'radio',
                name: 'destroy-memory',
                checked: removeMemory,
                disabled: blocked || !remeConfigured,
                onChange: () => { setRemoveMemory(true); setError('') },
              }),
              h('span', null,
                h('span', { style: styles.radioLabel }, '同时清空长期记忆（ReMe）'),
                h('span', { style: styles.hint },
                  remeConfigured
                    ? `会停止 ReMe、删除并重建 ${remeDataDir.path || '已配置的数据目录'}，再启动并健康检查。`
                    : '未配置 ReMe 数据目录；要清空记忆，先在页面底部“高级配置”里填写。'))),
              removeMemory && remeConfigured
                ? h('div', { style: styles.memoryConfirmBox },
                    h(MessageBox, { tone: 'warn' },
                      '清空长期记忆会删除所有 TA 家共用的 ReMe 记忆，且不可恢复。'),
                    h(Field, { label: '输入“清空记忆”确认' },
                      h('input', {
                        style: styles.input,
                        value: memoryWord,
                        placeholder: '清空记忆',
                        disabled: blocked,
                        onChange: event => {
                          setMemoryWord(event.target.value)
                          setError('')
                        },
                      })))
                : null,
              h(Field, { label: '输入“销毁”确认' },
                h('input', {
                  style: styles.input,
                  value: destroyWord,
                  placeholder: '销毁',
                  disabled: blocked,
                  onChange: event => {
                    setDestroyWord(event.target.value)
                    setError('')
                  },
                })),
              h('div', { style: styles.actionRow },
                h(ActionButton, {
                  variant: 'danger',
                  disabled: !destroyReady,
                  busy: busy === 'destroy',
                  onClick: () => run('destroy'),
                }, busy === 'destroy'
                  ? '正在销毁…'
                  : removeMemory ? '删除本地档案并清空记忆' : '删除 TA 的本地档案'))),
            error ? h(MessageBox, { tone: 'error' }, error) : null)
        }

        /* -------------------------------------------------------------- *
         * 人设（TA 是谁 / 关于你）
         * -------------------------------------------------------------- */

        function PersonaEditor({
          status, resource, reload, call, alive, onSaved, blocked = false, onDirtyChange,
        }) {
          const [draft, setDraft] = React.useState({ soul: '', user: '' })
          const [baseline, setBaseline] = React.useState({ soul: '', user: '', soulRevision: '', userRevision: '' })
          const [previewOpen, setPreviewOpen] = React.useState(false)
          const [saving, setSaving] = React.useState(false)
          const savingRef = React.useRef(false)
          const [saveError, setSaveError] = React.useState('')
          const [conflict, setConflict] = React.useState(false)
          const [notice, setNotice] = React.useState('')

          const data = resource.data
          const version = resource.version || 0
          // 家一旦创建（哪怕人设还是空的）就允许编辑；initialized 只用于“完成设置”。
          const hasHome = Boolean(status && (status.existing || status.initialized))
          const personaStatus = (status && status.persona) || {}
          const budgets = {
            soul: Number(data && data.budgets && data.budgets.soul)
              || Number(personaStatus.soulBudget)
              || DEFAULT_PERSONA_BUDGETS.soul,
            user: Number(data && data.budgets && data.budgets.user)
              || Number(personaStatus.userBudget)
              || DEFAULT_PERSONA_BUDGETS.user,
          }
          const failed = !data && (resource.phase === 'error' || resource.phase === 'unavailable')
          const loading = !data && resource.phase === 'loading'
          // revision 是文件内容哈希，拿到 revision 才说明草稿已经和磁盘同步。
          const hydrated = !data || Boolean(baseline.soulRevision || baseline.userRevision)
          const disabled = !hasHome || !data || saving || !hydrated || blocked
          const dirty = Boolean(data) && hydrated
            && (draft.soul !== baseline.soul || draft.user !== baseline.user)

          React.useEffect(() => {
            if (typeof onDirtyChange === 'function') onDirtyChange(dirty)
          }, [dirty, onDirtyChange])
          const soulLength = draft.soul.length
          const userLength = draft.user.length
          const soulOver = soulLength > budgets.soul
          const userOver = userLength > budgets.user

          React.useEffect(() => {
            if (!data) return
            const soul = typeof data.soul === 'string' ? data.soul : ''
            const user = typeof data.user === 'string' ? data.user : ''
            setDraft({ soul, user })
            setBaseline({
              soul,
              user,
              soulRevision: data.soulRevision || '',
              userRevision: data.userRevision || '',
            })
            setPreviewOpen(false)
            setSaveError('')
            setConflict(false)
            setNotice('')
          }, [data, version])

          function update(kind, value) {
            if (savingRef.current) return
            setDraft(previous => ({ ...previous, [kind]: value }))
            setPreviewOpen(false)
            setSaveError('')
            setConflict(false)
            setNotice('')
          }

          function reloadPersona() {
            setSaveError('')
            setConflict(false)
            setPreviewOpen(false)
            setNotice('')
            void reload()
          }

          function openPreview() {
            if (!hasHome || !data || savingRef.current || blocked) return
            if (soulLength > PERSONA_MAX_CHARS) {
              setSaveError(`SOUL.md 最多 ${PERSONA_MAX_CHARS} 字（当前 ${soulLength} 字），保存会被拒绝。`)
              return
            }
            if (userLength > PERSONA_MAX_CHARS) {
              setSaveError(`USER.md 最多 ${PERSONA_MAX_CHARS} 字（当前 ${userLength} 字），保存会被拒绝。`)
              return
            }
            setSaveError('')
            setNotice('')
            setConflict(false)
            setPreviewOpen(true)
          }

          function resetDraft() {
            if (savingRef.current) return
            setDraft({ soul: baseline.soul, user: baseline.user })
            setPreviewOpen(false)
            setSaveError('')
            setConflict(false)
            setNotice('')
          }

          async function save() {
            if (!hasHome || !data || savingRef.current || blocked) return
            if (soulLength > PERSONA_MAX_CHARS || userLength > PERSONA_MAX_CHARS) {
              setSaveError(`单个人设文件最多 ${PERSONA_MAX_CHARS} 字，保存会被拒绝。`)
              return
            }
            const submitted = {
              soul: draft.soul,
              user: draft.user,
              soulRevision: baseline.soulRevision,
              userRevision: baseline.userRevision,
            }
            savingRef.current = true
            setSaving(true)
            setSaveError('')
            setConflict(false)
            setNotice('')
            try {
              const saved = await call('/persona', { method: 'PUT', body: submitted })
              if (!alive.current) return
              setBaseline({
                soul: submitted.soul,
                user: submitted.user,
                soulRevision: saved && saved.soulRevision ? saved.soulRevision : baseline.soulRevision,
                userRevision: saved && saved.userRevision ? saved.userRevision : baseline.userRevision,
              })
              setPreviewOpen(false)
              setNotice('人设已保存。之后开始的会话会使用更新后的内容。')
              if (typeof onSaved === 'function') onSaved()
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
              ? '正在读取人设…'
              : !hydrated
                ? '正在载入人设…'
              : failed
                ? '人设读取失败，重新加载后编辑'
                : ''

          function textarea(kind, value, label) {
            return h('textarea', {
              style: {
                ...styles.input,
                minHeight: 180,
                resize: 'vertical',
                lineHeight: 1.55,
                fontFamily: 'inherit',
              },
              rows: 10,
              value,
              placeholder,
              disabled,
              'aria-label': label,
              onChange: event => update(kind, event.target.value),
            })
          }

          function counterRow(length, budget, over, emptyHint) {
            return h('div', { style: styles.counterRow },
              h('span', { style: over ? styles.warnText : styles.muted }, `${length} / ${budget} 字`),
              over
                ? h('span', { style: styles.warnText },
                    `超出预算 ${length - budget} 字，实际注入时只使用前 ${budget} 字`)
                : null,
              hasHome && data && !length ? h('span', { style: styles.warnText }, emptyHint) : null,
              hasHome && data && length > PERSONA_MAX_CHARS
                ? h('span', { style: styles.dangerText }, `超过 ${PERSONA_MAX_CHARS} 字上限，无法保存`)
                : null)
          }

          return h(React.Fragment, null,
            h(Section, {
              title: 'TA 是谁',
              description: 'SOUL.md：TA 的人格底色、在意的事和说话方式。',
            },
            !hasHome
              ? h(MessageBox, { tone: 'info' }, '先创建 TA 的家，之后才能编辑人设。')
              : null,
            hasHome && failed
              ? h(MessageBox, {
                  tone: resource.phase === 'unavailable' ? 'warn' : 'error',
                  action: h(ActionButton, { onClick: reloadPersona }, '重新加载'),
                },
                `${resource.phase === 'unavailable' ? '人设接口不可用' : '人设读取失败'}：${resource.error || '请重试。'}`)
              : null,
            hasHome && data && resource.error
              ? h(MessageBox, { tone: 'warn' }, `人设刷新失败：${resource.error}（显示的是上次读取的内容）`)
              : null,
            hasHome && loading
              ? h('p', { role: 'status', 'aria-busy': 'true', style: styles.hint }, '正在读取 SOUL 和 USER…')
              : null,
            textarea('soul', draft.soul, 'TA 是谁（SOUL.md）'),
            counterRow(soulLength, budgets.soul, soulOver, '必填：完成设置前需要填写')),
            h(Section, {
              title: '关于你',
              description: 'USER.md：关于你的事，TA 会一直记得。',
            },
            !hasHome
              ? h(MessageBox, { tone: 'info' }, '先创建 TA 的家，之后才能编辑人设。')
              : null,
            textarea('user', draft.user, '关于你（USER.md）'),
            counterRow(userLength, budgets.user, userOver, '必填：完成设置前需要填写'),
            h('p', { style: styles.hint },
              '保存前会先显示实际注入内容的预览。超预算的部分不会被注入；空白内容允许保存，但完成设置要求两节都非空。'),
            blocked
              ? h(MessageBox, { tone: 'info' }, 'TA 正在转生或销毁中，人设暂时不能保存；操作完成后会自动恢复。')
              : null,
            conflict
              ? h(MessageBox, {
                  tone: 'error',
                  action: h(ActionButton, { onClick: reloadPersona }, '重新加载'),
                }, '文件已被其他会话修改，请刷新后重试。当前草稿已保留。')
              : null,
            saveError ? h(MessageBox, { tone: 'error' }, saveError) : null,
            notice ? h(MessageBox, { tone: 'success' }, notice) : null,
            previewOpen
              ? h('div', { style: styles.previewBox },
                  h('h4', { style: styles.subTitle }, '保存前预览：实际注入内容'),
                  h('p', { style: styles.hint },
                    `预览按注入顺序分节。SOUL 预算 ${budgets.soul} 字，USER 预算 ${budgets.user} 字；超出预算的部分只在预览里展示，实际不会注入。`),
                  h('pre', { style: styles.previewText }, buildPersonaPreview(draft, budgets)),
                  h('div', { style: styles.actionRow },
                    h(ActionButton, { variant: 'primary', busy: saving, onClick: save },
                      saving ? '保存中…' : '确认保存'),
                    h(ActionButton, { disabled: saving, onClick: () => setPreviewOpen(false) }, '返回修改')))
              : h('div', { style: styles.actionRow },
                  h(ActionButton, {
                    variant: 'primary',
                    disabled: !dirty || !hasHome || !data || blocked,
                    busy: saving,
                    onClick: openPreview,
                  }, '保存人设'),
                  h(ActionButton, { disabled: !dirty || saving, onClick: resetDraft }, '撤销修改'),
                  h('span', { style: styles.muted },
                    saving ? '保存中…' : dirty ? '有未保存修改' : data ? '已保存' : ''),
                  dirty && data ? h('span', { style: styles.hint }, '保存前会先预览') : null)))
        }

        /* -------------------------------------------------------------- *
         * 连接（ReMe / IM）
         * -------------------------------------------------------------- */

        function Connections({ status, resource, reload, alive }) {
          const [testing, setTesting] = React.useState(false)
          const testingRef = React.useRef(false)
          const data = resource.data
          const reme = (data && data.reme) || (status && status.reme) || null
          const im = (data && data.im) || (status && status.im) || null
          const hasError = Boolean(resource.error)
          const accounts = im && Array.isArray(im.accounts) ? im.accounts : []
          const home = status && status.home

          async function testConnections() {
            if (testingRef.current) return
            testingRef.current = true
            setTesting(true)
            try {
              await reload()
            } finally {
              testingRef.current = false
              if (alive.current) setTesting(false)
            }
          }

          const remeTone = reme && reme.state === 'connected'
            ? 'success'
            : reme && reme.state === 'error' ? 'error' : 'warn'
          const imTone = imCompatible(im) ? 'success' : im && im.installed === false ? 'idle' : 'warn'

          return h(Section, {
            title: '连接',
            description: 'ReMe 提供长期记忆；IM 让你在飞书里找到 TA。两者都是可选的。',
          },
          hasError
            ? h(MessageBox, {
                tone: resource.phase === 'unavailable' ? 'warn' : 'error',
                action: h(ActionButton, { onClick: testConnections, busy: testing }, '重新检测'),
              },
              data
                ? `连接检测失败：${resource.error}（显示的是上次检测结果）`
                : `${resource.phase === 'unavailable' ? '连接检测接口不可用' : '连接检测失败'}：${resource.error || '请重试。'}`)
            : null,
          h('div', { style: styles.connectionGrid },
            h('div', { style: styles.connectionCard },
              h('div', { style: styles.connectionHead },
                h('h4', { style: styles.subTitle }, 'ReMe · 长期记忆'),
                h('span', { style: toneBadgeStyle(remeTone) }, describeReme(reme))),
              h('p', { style: styles.muted }, reme && reme.endpoint ? reme.endpoint : '地址未配置'),
              reme && reme.message ? h('p', { style: styles.hint }, reme.message) : null,
              h('p', { style: styles.hint }, '地址可以在页面底部“高级配置”里修改；未连接时 TA 仍然可以使用。'),
              h('div', { style: styles.actionRow },
                h(ActionButton, { busy: testing, onClick: testConnections }, testing ? '检测中…' : '测试连接'))),
            h('div', { style: styles.connectionCard },
              h('div', { style: styles.connectionHead },
                h('h4', { style: styles.subTitle }, 'IM'),
                h('span', { style: toneBadgeStyle(imTone) }, describeIm(im))),
              h('p', { style: styles.bodyText }, imGuidance(im)),
              accounts.length > 0
                ? h('ul', { style: styles.accountList },
                    accounts.map((account, index) => h('li', {
                      key: (account && account.id) || index,
                      style: styles.accountItem,
                    },
                    h('div', { style: styles.accountHead },
                      h('strong', null, (account && account.name) || '未命名账号'),
                      account && account.platform ? h('span', { style: styles.muted }, account.platform) : null,
                      h('span', { style: account && account.compatible ? styles.okText : styles.warnText },
                        account && account.compatible ? '兼容' : '不兼容')),
                    account && account.compatible
                      ? null
                      : h('ul', { style: styles.reasonList },
                          imAccountReasons(account, home).map((reason, reasonIndex) => h('li', { key: reasonIndex }, reason))),
                    account && account.cwd
                      ? h('p', { style: styles.hint }, `工作目录：${account.cwd}`)
                      : null)))
                : h('p', { style: styles.hint },
                    im && im.installed === false ? '没有安装 IM Connect。' : '还没有可用的 IM 会话。'),
              h('p', { style: styles.hint }, '设置页只做检测，不会修改 IM Connect 的配置；旧会话也不会被追溯成 TA。'),
              h('div', { style: styles.actionRow },
                h(ActionButton, { busy: testing, onClick: testConnections }, testing ? '检测中…' : '重新检测')))))
        }

        /* -------------------------------------------------------------- *
         * TA 写的东西
         * -------------------------------------------------------------- */

        function GeneratedSection({ status }) {
          const generated = (status && status.generated) || {}
          const diaryCount = Number(generated.diaryCount) || 0
          return h(Section, {
            title: 'TA 写的东西',
            description: '这些内容由 TA 的回顾自动生成，这里只读展示，不能编辑。',
          },
          h('dl', { style: styles.factGrid },
            h(Fact, { label: 'MEMORY.md', value: generated.memory ? '已生成' : '尚未生成' }),
            h(Fact, { label: 'self/', value: generated.self ? '已生成' : '尚未生成' }),
            h(Fact, {
              label: '日记',
              value: `${diaryCount} 篇${generated.latestDiary ? ` · 最新 ${generated.latestDiary}` : ''}`,
            })),
          h('p', { style: styles.hint }, '回忆、日记和自我理解会在夜间回顾后逐渐出现。'))
        }

        /* -------------------------------------------------------------- *
         * 完成设置
         * -------------------------------------------------------------- */

        function CompletionSection({ status, integrations, onClose, blocked = false }) {
          const alive = useAlive()
          const [revealed, setRevealed] = React.useState(false)
          const [busy, setBusy] = React.useState(false)
          const busyRef = React.useRef(false)
          const [error, setError] = React.useState('')

          const initialized = Boolean(status && status.initialized)
          const persona = (status && status.persona) || {}
          const missing = []
          if (!persona.soul) missing.push('TA 是谁（SOUL）')
          if (!persona.user) missing.push('关于你（USER）')
          if (status && status.writable === false) missing.push('家目录可写')
          const canComplete = initialized && missing.length === 0 && !blocked
          const reme = (integrations && integrations.reme) || (status && status.reme) || null
          const im = (integrations && integrations.im) || (status && status.im) || null

          async function findTa() {
            if (busyRef.current) return
            busyRef.current = true
            setBusy(true)
            setError('')
            try {
              await openTaWorkspace(status && status.home)
              if (!alive.current) return
              if (typeof onClose === 'function') onClose()
            } catch (cause) {
              if (alive.current && !(cause && cause.cancelled)) setError(errorMessage(cause))
            } finally {
              busyRef.current = false
              if (alive.current) setBusy(false)
            }
          }

          return h(Section, {
            title: '完成设置',
            description: '家、SOUL 和 USER 都准备好了，就可以去找 TA。',
          },
          !initialized
            ? h('p', { style: styles.hint }, '先创建 TA 的家，再填写人设。')
            : missing.length > 0
              ? h(MessageBox, { tone: 'warn' }, `还差：${missing.join('、')}。处理完成后再回来完成设置。`)
              : h('p', { style: styles.hint }, 'ReMe 和 IM 不影响完成，可以稍后再接。'),
          h('div', { style: styles.actionRow },
            h(ActionButton, {
              variant: 'primary',
              disabled: !canComplete || revealed,
              busy: busy,
              onClick: () => setRevealed(true),
            }, revealed ? '已完成设置' : '完成设置')),
          revealed && canComplete
            ? h('div', { style: styles.completeBox },
                h('h4', { style: styles.subTitle }, 'TA 已经可以入住了'),
                h('dl', { style: styles.factGrid },
                  h(Fact, { label: '本地档案', value: status.home || '（未知路径）' }),
                  h(Fact, { label: 'SOUL', value: `${Number(persona.soulChars) || 0} / ${Number(persona.soulBudget) || DEFAULT_PERSONA_BUDGETS.soul} 字` }),
                  h(Fact, { label: 'USER', value: `${Number(persona.userChars) || 0} / ${Number(persona.userBudget) || DEFAULT_PERSONA_BUDGETS.user} 字` }),
                  h(Fact, { label: 'ReMe', value: describeReme(reme) }),
                  h(Fact, { label: 'IM', value: describeIm(im) })),
                h('p', { style: styles.hint }, '打开 TA 的工作区开始聊天。ReMe 或 IM 还没接好也不影响现在使用。'),
                h('div', { style: styles.actionRow },
                  h(ActionButton, { variant: 'primary', busy, onClick: findTa },
                    busy ? '正在打开…' : '去找 TA'),
                  h(ActionButton, { disabled: busy, onClick: () => setRevealed(false) }, '稍后再说')),
                error ? h(MessageBox, { tone: 'error' }, error) : null)
            : null)
        }

        /* -------------------------------------------------------------- *
         * 高级配置（configForms，过滤 taHome）
         * -------------------------------------------------------------- */

        function AdvancedSettings({ configForms }) {
          const alive = useAlive()
          const [form, setForm] = React.useState(null)
          const [draft, setDraft] = React.useState(null)
          const [baseline, setBaseline] = React.useState(null)
          const [jurisdictionText, setJurisdictionText] = React.useState(ADVANCED_DEFAULTS.jurisdictions.join('\n'))
          const [phase, setPhase] = React.useState('loading')
          const [message, setMessage] = React.useState('')
          const [error, setError] = React.useState('')
          const [reloadToken, setReloadToken] = React.useState(0)
          const [saving, setSaving] = React.useState(false)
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
              for (const field of ADVANCED_FIELDS) {
                next[field] = snapshot.value[field] !== undefined
                  ? snapshot.value[field]
                  : ADVANCED_DEFAULTS[field]
              }
              setDraft(next)
              setBaseline(next)
              setJurisdictionText((Array.isArray(next.jurisdictions)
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

          function update(field, value) {
            if (savingRef.current) return
            editingRef.current = true
            setDraft(previous => previous ? { ...previous, [field]: value } : previous)
            setMessage('')
            setError('')
          }

          function reloadConfig() {
            setPhase('loading')
            setMessage('')
            setError('')
            setReloadToken(value => value + 1)
          }

          async function save() {
            if (!form || !draft || !baseline || savingRef.current) return
            const target = {
              ...draft,
              jurisdictions: parseJurisdictions(jurisdictionText),
            }
            if (target.jurisdictions.length === 0) {
              setError('至少保留一个只读辖区。')
              return
            }
            if (target.jurisdictions.some(root => root === '/' || root === '~')) {
              setError('辖区不能是 / 或 ~。')
              return
            }
            if (!Number.isInteger(target.captureInterval) || target.captureInterval < 1 || target.captureInterval > 60) {
              setError('捕获间隔必须是 1–60 的整数。')
              return
            }
            if (!Number.isInteger(target.stickerMinGapMinutes) || target.stickerMinGapMinutes < 0 || target.stickerMinGapMinutes > 1440) {
              setError('表情最小间隔必须是 0–1440 的整数（分钟）。')
              return
            }
            if (!Number.isInteger(target.stickerMaxPerDay) || target.stickerMaxPerDay < 1 || target.stickerMaxPerDay > 100) {
              setError('每日表情上限必须是 1–100 的整数。')
              return
            }
            try {
              const endpoint = new URL(target.remeEndpoint)
              if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('协议')
            } catch {
              setError('ReMe 地址必须是 http(s) URL。')
              return
            }
            const remeDataDir = String(target.remeDataDir == null ? '' : target.remeDataDir).trim()
            if (remeDataDir && !(remeDataDir === '~' || remeDataDir.startsWith('~/') || remeDataDir.startsWith('/'))) {
              setError('ReMe 数据目录必须是绝对路径，或以 ~ 开头。')
              return
            }
            target.remeDataDir = remeDataDir
            for (const clock of [target.heartbeatActiveStart, target.heartbeatActiveEnd, target.jurisdictionOutingTime]) {
              if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(clock))) {
                setError(`时间格式应为 HH:MM，当前是 ${clock}。`)
                return
              }
            }
            try {
              new Intl.DateTimeFormat('en-US', { timeZone: target.timezone })
            } catch {
              setError(`无效时区：${target.timezone}。`)
              return
            }

            let snapshot
            try {
              snapshot = form.getSnapshot()
            } catch {
              setError('配置状态不可用，请刷新页面重试。')
              return
            }
            if (snapshot.writable === false) {
              setError('当前 profile 不允许写入配置。')
              return
            }
            // 只提交高级字段；taHome 永远不在 FIELD 列表里。
            const changed = ADVANCED_FIELDS.filter(field => JSON.stringify(target[field]) !== JSON.stringify(baseline[field]))
            if (changed.length === 0) {
              setMessage('没有修改。')
              setError('')
              return
            }
            savingRef.current = true
            setSaving(true)
            setPhase('ready')
            setMessage('正在保存…')
            setError('')
            try {
              const ops = changed.map(field => ({ op: 'set', path: [field], value: target[field] }))
              const accepted = await form.mutate(ops, snapshot.revision)
              if (!alive.current) return
              if (!accepted) throw new Error('宿主拒绝了这次配置写入。')
              editingRef.current = false
              setDraft(target)
              setBaseline(target)
              setJurisdictionText(target.jurisdictions.join('\n'))
              setMessage('已保存。配置已即时生效。')
            } catch (cause) {
              if (alive.current) setError(errorMessage(cause))
            } finally {
              savingRef.current = false
              if (alive.current) setSaving(false)
            }
          }

          function reset() {
            if (!baseline || savingRef.current) return
            editingRef.current = false
            setDraft({ ...baseline })
            setJurisdictionText((Array.isArray(baseline.jurisdictions)
              ? baseline.jurisdictions
              : ADVANCED_DEFAULTS.jurisdictions).join('\n'))
            setMessage('')
            setError('')
          }

          const disabled = saving
          const dirty = Boolean(draft && baseline) && (
            ADVANCED_FIELDS.some(field => JSON.stringify(draft[field]) !== JSON.stringify(baseline[field]))
            || JSON.stringify(parseJurisdictions(jurisdictionText)) !== JSON.stringify(baseline.jurisdictions))

          function textInput(field, placeholder) {
            return h('input', {
              style: styles.input,
              value: draft[field] == null ? '' : draft[field],
              placeholder,
              disabled,
              onChange: event => update(field, event.target.value),
            })
          }

          function numberInput(field, min, max) {
            return h('input', {
              type: 'number',
              min,
              max,
              style: styles.input,
              value: draft[field] == null ? '' : draft[field],
              disabled,
              onChange: event => update(field, Number(event.target.value)),
            })
          }

          return h('details', { style: styles.details },
            h('summary', { style: styles.detailsSummary }, '高级配置（通常不需要修改）'),
            h('div', { style: styles.detailsBody },
              phase === 'loading'
                ? h('p', { role: 'status', 'aria-busy': 'true', style: styles.muted }, '正在读取配置…')
                : null,
              phase === 'unavailable'
                ? h(MessageBox, {
                    tone: 'warn',
                    action: h(ActionButton, { onClick: reloadConfig }, '重新读取'),
                  }, message || '配置服务不可用。')
                : null,
              phase === 'ready' && draft
                ? h(React.Fragment, null,
                    h('p', { style: styles.hint },
                      '身份文件请在“TA 是谁 / 关于你”里编辑。这里的修改会写入当前 profile，并即时生效。'),
                    h(Field, { label: 'ReMe 地址', hint: '建议只指向本机回环地址；capture 会把对话写入这里。' },
                      textInput('remeEndpoint', 'http://127.0.0.1:2333')),
                    h(Field, { label: 'ReMe 数据目录', hint: '只有销毁时选择“同时清空长期记忆”才会使用；留空表示不允许清空。只接受绝对路径或 ~ 开头的路径，例如本机部署是 ~/TATA/memory。' },
                      textInput('remeDataDir', '~/TATA/memory')),
                    h(Toggle, {
                      label: '启用对话捕获',
                      hint: '关闭后不把日常对话送入长期记忆。',
                      checked: draft.captureEnabled,
                      disabled,
                      onChange: value => update('captureEnabled', value),
                    }),
                    h(Field, { label: '每几轮封一批', hint: '1–60 的整数。' },
                      numberInput('captureInterval', 1, 60)),
                    h('h4', { style: styles.subTitle }, '夜间回顾'),
                    h(Toggle, {
                      label: '22:30 ReMe 整理',
                      checked: draft.dreamEnabled,
                      disabled,
                      onChange: value => update('dreamEnabled', value),
                    }),
                    h(Toggle, {
                      label: '02:00 清理旧出门记录',
                      checked: draft.outingCleanupEnabled,
                      disabled,
                      onChange: value => update('outingCleanupEnabled', value),
                    }),
                    h(Toggle, {
                      label: '22:45 辖区人格化查看',
                      hint: '由 TA 自己读当天文件和对话，写一份辖区出门记录，供回顾使用。',
                      checked: draft.jurisdictionOutingEnabled,
                      disabled,
                      onChange: value => update('jurisdictionOutingEnabled', value),
                    }),
                    h(Field, { label: '辖区查看时间', hint: '24 小时制，例如 22:45。' },
                      textInput('jurisdictionOutingTime', '22:45')),
                    h(Field, { label: '时区' }, textInput('timezone', 'Asia/Shanghai')),
                    h('h4', { style: styles.subTitle }, '主动消息'),
                    h(Toggle, {
                      label: '启用心跳',
                      hint: '默认关闭。开启后只在活跃时段、inbox 非空时创建 life 会话。',
                      checked: draft.heartbeatEnabled,
                      disabled,
                      onChange: value => update('heartbeatEnabled', value),
                    }),
                    h(Field, { label: '活跃开始' }, textInput('heartbeatActiveStart', '08:00')),
                    h(Field, { label: '活跃结束' }, textInput('heartbeatActiveEnd', '23:00')),
                    h('h4', { style: styles.subTitle }, '记忆与辖区'),
                    h(Field, { label: '只读辖区', hint: '每行一个根目录；不能填 / 或 ~。' },
                      h('textarea', {
                        style: { ...styles.input, minHeight: 64, resize: 'vertical', lineHeight: 1.5 },
                        value: jurisdictionText,
                        disabled,
                        onChange: event => {
                          editingRef.current = true
                          setJurisdictionText(event.target.value)
                          setMessage('')
                          setError('')
                        },
                      })),
                    h('h4', { style: styles.subTitle }, '表情频率'),
                    h(Field, { label: '两次表情的最小间隔（分钟）', hint: '0–1440。' },
                      numberInput('stickerMinGapMinutes', 0, 1440)),
                    h(Field, { label: '每个会话每天最多几个表情', hint: '1–100。' },
                      numberInput('stickerMaxPerDay', 1, 100)),
                    h('div', { style: styles.actionRow },
                      h(ActionButton, { variant: 'primary', disabled, onClick: save },
                        saving ? '保存中…' : '保存配置'),
                      h(ActionButton, { disabled, onClick: reset }, '还原修改'),
                      (message || dirty) ? h('span', {
                        role: 'status',
                        'aria-live': 'polite',
                        style: styles.muted,
                      }, message || '有未保存修改') : null),
                    error ? h(MessageBox, { tone: 'error' }, error) : null)
                : null))
        }

        /* -------------------------------------------------------------- *
         * 花销卡
         * -------------------------------------------------------------- */

        function UsageCard() {
          const [report, setReport] = React.useState(null)
          const [error, setError] = React.useState('')
          React.useEffect(() => {
            let alive = true
            const controller = new AbortController()
            const timeout = setTimeout(() => controller.abort(), 8000)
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
          }, [])
          if (error) return h('div', { role: 'alert', style: { padding: '8px 0', fontSize: 12, opacity: 0.65 } }, `花销接口暂不可用：${error}`)
          if (!report) return h('div', { style: { padding: '8px 0', fontSize: 12, opacity: 0.6 } }, '正在读取花销…')
          const money = value => value == null ? '—' : `${report.currency === 'CNY' || report.currency == null ? '¥' : `${report.currency} `}${Number(value).toFixed(3)}`
          const tokens = value => Number(value || 0).toLocaleString('zh-CN')
          const total = report.total || { tokens: {}, costCny: null }
          const allTokens = (total.tokens.uncachedInput || 0) + (total.tokens.cacheRead || 0) + (total.tokens.cacheWrite || 0) + (total.tokens.output || 0)
          return h('section', {
            style: {
              padding: '14px 16px',
              border: '1px solid var(--dsw-alias-border-l2, transparent)',
              borderRadius: 10,
              background: 'var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, transparent))',
            },
          },
          h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' } },
            h('h3', { style: { margin: 0, fontSize: 13 } }, '花销'),
            h('span', { style: { fontSize: 18, fontWeight: 700 } }, money(total.costCny)),
            h('span', { style: { fontSize: 11, opacity: 0.6 } }, `${tokens(allTokens)} tokens · ${total.turns || 0} 轮${total.unpricedTurns ? ` · ${total.unpricedTurns} 轮未定价` : ''}`)),
          h('div', { style: { display: 'flex', gap: 12, marginTop: 8, fontSize: 11, opacity: 0.65, flexWrap: 'wrap' } },
            h('span', null, 'DSH agent 估算'),
            h('a', { href: '/api/dsh-ta/usage/export.csv', style: { color: 'inherit' } }, '导出 CSV'),
            h('a', { href: '/api/dsh-ta/usage/export.json', style: { color: 'inherit' } }, '导出 JSON')),
          h('div', { style: { marginTop: 10, display: 'grid', gap: 4, fontSize: 11, opacity: 0.72 } },
            ...Object.entries(report.byCategory || {}).map(([name, value]) => h('div', { key: name, style: { display: 'flex', justifyContent: 'space-between' } },
              h('span', null, name), h('span', null, `${money(value.costCny)} · ${tokens(Object.values(value.tokens || {}).reduce((a, b) => a + Number(b || 0), 0))} tok`)))))
        }

        /* -------------------------------------------------------------- *
         * 表情 toolview
         * -------------------------------------------------------------- */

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
            return h('span', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, inherit)' } },
              block?.error?.message || '表情发送失败')
          }
          return h('span', { style: { fontSize: 12, opacity: 0.7 } }, value?.text ? `表情已发送 · ${value.text}` : '表情已发送')
        }

        /* -------------------------------------------------------------- *
         * 侧栏入口
         * -------------------------------------------------------------- */

        function TaEntry({ wide }) {
          const alive = useAlive()
          const [busy, setBusy] = React.useState(false)
          const busyRef = React.useRef(false)
          const [error, setError] = React.useState('')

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
              try {
                const signal = typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(5000) : undefined
                const status = await requestJson('/status', { signal })
                initialized = status && status.initialized
              } catch {
                /* 旧 Host 没有设置接口时继续按工作区查找 */
              }
              if (initialized === false) {
                const message = 'TA 还没有家：请先打开 设置 → TA 的家 完成初始化'
                if (alive.current) setError(message)
                return
              }
              await openTaWorkspace(configuredHome())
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

        function TaIcon({ size, active }) {
          return h('svg', {
            'aria-hidden': true,
            viewBox: '0 0 24 24',
            width: size,
            height: size,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.9,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            style: { opacity: active ? 1 : 0.82, display: 'block' },
          },
          h('path', { d: 'M4.5 20.5h15' }),
          h('path', { d: 'M6 20.5V9.5L12 4.5l6 5v11' }),
          h('path', { d: 'M12 9.2l.65 1.8 1.8.65-1.8.65-.65 1.8-.65-1.8-1.8-.65 1.8-.65z', strokeWidth: 1.4 }))
        }

        /* -------------------------------------------------------------- *
         * 单页设置面板
         * -------------------------------------------------------------- */

        function TaSettings(props) {
          const { call, alive } = useApi()
          const [statusState, reloadStatus] = useResource('/status', call, alive)
          const [personaState, reloadPersona] = useResource('/persona', call, alive)
          const [integrationsState, reloadIntegrations] = useResource('/integrations', call, alive)
          const [operationBusy, setOperationBusy] = React.useState(false)
          const [personaDirty, setPersonaDirty] = React.useState(false)

          const refreshAll = React.useCallback(() => {
            void reloadStatus()
            void reloadPersona()
            void reloadIntegrations()
          }, [reloadStatus, reloadPersona, reloadIntegrations])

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
          const lifecycleBusy = Boolean(status && (status.lifecycle === 'reincarnating' || status.lifecycle === 'destroying'))
          const blocked = operationBusy || lifecycleBusy
          const onClose = props && typeof props.close === 'function' ? props.close : undefined

          let body
          if (!status) {
            body = h(StatusPlaceholder, {
              state: statusState,
              onRetry: reloadStatus,
              configForms,
            })
          } else {
            body = h(React.Fragment, null,
              statusState.error
                ? h(MessageBox, {
                    tone: 'warn',
                    action: h(ActionButton, { onClick: reloadStatus }, '刷新状态'),
                  }, `状态刷新失败：${statusState.error}`)
                : null,
              h(StatusCard, { status }),
              h(HomeSection, {
                status,
                integrationsState,
                call,
                alive,
                refreshAll,
                blocked,
                personaDirty,
                onBusyChange: setOperationBusy,
              }),
              h(PersonaEditor, {
                status,
                resource: personaState,
                reload: reloadPersona,
                call,
                alive,
                blocked,
                onDirtyChange: setPersonaDirty,
                onSaved: () => {
                  void reloadStatus()
                },
              }),
              h(Connections, {
                status,
                resource: integrationsState,
                reload: reloadIntegrations,
                alive,
              }),
              h(GeneratedSection, { status }),
              h(UsageCard),
              h(AdvancedSettings, { configForms }),
              h(CompletionSection, {
                status,
                integrations: integrationsState.data,
                onClose,
                blocked,
              }))
          }

          return h('div', { style: styles.page },
            h('header', { style: styles.pageHeader },
              h('h2', { style: styles.pageTitle }, 'TA 的家'),
              h('p', { style: styles.pageIntro },
                'TA 的家保存人格、日记和本地文件；长期记忆保存在 ReMe。两者可以分开处理；ReMe 和 IM 都可以稍后再接，不影响完成。')),
            body)
        }

        /* -------------------------------------------------------------- *
         * Slot 注册（保持 0.2.0 行为）
         * -------------------------------------------------------------- */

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
      },
    }
  },
})
