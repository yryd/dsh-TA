/**
 * dsh-ta 设置页 client 半边。
 *
 * 顶部 SegmentedTabs 分四个页签：
 *   配置（默认）→ 人设 → 状态 → 高级
 *
 * 信息架构：
 *   - 配置：服务就绪条、长期记忆（ReMe）与 IM 检测两列卡片、
 *     折叠的“TA 的家”（初始化 / 转生）、底部完成设置清单。
 *   - 人设：SOUL 与 USER 两个独立编辑器，各自预览、保存、409 冲突与重新加载。
 *   - 状态：纯只读统计，复用花销卡。
 *   - 高级：configForms 捕获、夜间回顾、心跳、辖区、时区、表情频率。
 *
 * 约束：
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

    const API_ROOT = '/api/dsh-ta'
    const DEFAULT_HOME_PATH = '~/TATA/home'
    const REQUEST_TIMEOUT_MS = 8000
    const PERSONA_MAX_CHARS = 5000
    const DEFAULT_PERSONA_BUDGETS = { soul: 2000, user: 4000 }

    const ADVANCED_DEFAULTS = {
      remeEndpoint: 'http://127.0.0.1:2333',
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
      'timezone',
      'stickerMinGapMinutes',
      'stickerMaxPerDay',
    ]

    // 读取配置时需要的全部字段（含 ReMe 地址）；ReMe 地址不出现于高级页。
    const CONFIG_FIELDS = ['remeEndpoint', ...ADVANCED_FIELDS]

    const TAB_ITEMS = [
      { value: 'config', label: '配置', id: 'ta-tab-config', panelId: 'ta-panel-config' },
      { value: 'persona', label: '人设', id: 'ta-tab-persona', panelId: 'ta-panel-persona' },
      { value: 'status', label: '状态', id: 'ta-tab-status', panelId: 'ta-panel-status' },
      { value: 'advanced', label: '高级', id: 'ta-tab-advanced', panelId: 'ta-panel-advanced' },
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

    /**
     * configForms 中 dsh-ta 节点的读取 / 编辑 / 保存状态。
     * 配置页的 ReMe 地址与高级页共用同一个 draft；各自只提交自己负责的字段。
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

    /* ------------------------------------------------------------------ *
     * Scoped 样式（全部 .ta- 前缀，仅使用 --dsw-alias-* token）
     * ------------------------------------------------------------------ */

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
.ta-counter{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit);min-width:0}
.ta-counter-warn{color:var(--dsw-alias-state-warn-primary,inherit)}
.ta-counter-error{color:var(--dsw-alias-state-error-primary,inherit)}
.ta-check{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start;gap:9px;padding:8px 0;cursor:pointer}
.ta-check input[type="checkbox"]{width:15px;height:15px;margin:3px 0 0;accent-color:var(--dsw-alias-brand-primary,currentColor)}
.ta-check-copy{display:grid;gap:2px;min-width:0}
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
.ta-usage-bar{display:grid;gap:6px;min-width:0}
.ta-usage-bar-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:12px}
.ta-bar{height:5px;border-radius:999px;background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2,transparent));overflow:hidden}
.ta-bar-fill{height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary,currentColor)}
.ta-bar-fill.is-over{background:var(--dsw-alias-state-warn-primary,currentColor)}

/* 折叠“TA 的家” */
.ta-fold{display:grid;gap:0;min-width:0}
.ta-fold-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;width:100%;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .2s,background .2s}
.ta-fold-head:hover{border-color:var(--dsw-alias-border-l1,var(--dsw-alias-border-l2,transparent));background:var(--dsw-alias-bg-layer-1,transparent)}
.ta-fold-icon{font-size:14px;line-height:1}
.ta-fold-path{flex:1 1 180px;min-width:0;font-size:12.5px;overflow-wrap:anywhere}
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

/* 完成设置 */
.ta-checklist{list-style:none;margin:0;padding:0;display:grid;gap:7px}
.ta-check-item{display:flex;align-items:flex-start;gap:9px;font-size:12px;line-height:1.5}
.ta-check-mark{display:grid;place-items:center;flex:none;width:17px;height:17px;border:1px solid var(--dsw-alias-border-l2,transparent);border-radius:50%;font-size:10px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-check-item.is-ok .ta-check-mark{border-color:var(--dsw-alias-state-success-secondary,var(--dsw-alias-border-l2,transparent));color:var(--dsw-alias-state-success-primary,inherit)}
.ta-check-item.is-missing .ta-check-mark{border-color:var(--dsw-alias-state-warn-secondary,var(--dsw-alias-border-l2,transparent));color:var(--dsw-alias-state-warn-primary,inherit)}
.ta-complete-box{display:grid;gap:10px;padding:12px;border:1px solid var(--dsw-alias-state-success-secondary,var(--dsw-alias-border-l2,transparent));border-radius:12px;background:var(--dsw-alias-bg-layer-2,transparent)}

/* 花销卡 */
.ta-usage-top{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap}
.ta-usage-money{font-size:18px;font-weight:700;line-height:1.2}
.ta-usage-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-usage-links{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:8px;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}
.ta-link{color:inherit;text-decoration:underline}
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

    /* ------------------------------------------------------------------ *
     * 纯计算与文案
     * ------------------------------------------------------------------ */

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
      if (!reme) return 'ReMe 状态未知'
      if (reme.state === 'connected') return 'ReMe 已连接'
      if (reme.state === 'error') return 'ReMe 异常'
      return 'ReMe 未连接'
    }

    function describeRemeShort(reme) {
      if (!reme) return '未检测'
      if (reme.state === 'connected') return '已连接'
      if (reme.state === 'error') return '异常'
      if (reme.state === 'disconnected') return '未连接'
      return '未检测'
    }

    function remeTone(reme) {
      if (!reme) return 'idle'
      if (reme.state === 'connected') return 'success'
      if (reme.state === 'error') return 'error'
      return 'warn'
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

    function describeImShort(im) {
      if (!im) return '未检测'
      if (im.installed === false) return '未安装'
      const accounts = Array.isArray(im.accounts) ? im.accounts : []
      if (imCompatible(im)) return '已连接'
      if (accounts.length > 0) return '不匹配'
      return '未连接'
    }

    function imTone(im) {
      if (!im) return 'idle'
      if (im.installed === false) return 'idle'
      if (imCompatible(im)) return 'success'
      const accounts = Array.isArray(im.accounts) ? im.accounts : []
      return accounts.length > 0 ? 'warn' : 'idle'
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
      return reme.message || '未连接；TA 仍可聊天，但不会长期记住以前的事。'
    }

    function describeImSummary(im) {
      if (!im) return '尚未检测'
      if (im.installed === false) return '未安装 IM Connect'
      if (imCompatible(im)) return '有兼容的私聊账号'
      const accounts = Array.isArray(im.accounts) ? im.accounts : []
      return accounts.length > 0 ? '检测到账号，但未全部符合条件' : '还没有 IM 会话'
    }

    /** 整体生命周期：未初始化 / 可用 / 降级可用 / 需要处理 / 转生中。 */
    function overallStatus(status) {
      const lifecycle = status && status.lifecycle
      if (lifecycle === 'reincarnating') {
        return { label: '转生中', tone: 'business', hint: '正在准备新的家；完成后会自动刷新。' }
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
      return { label: '可用', tone: 'success', hint: '本地档案、ReMe 和 IM 都正常。' }
    }

    function buildPersonaFieldPreview(field, text, budget) {
      const title = field === 'soul' ? '# 你是谁' : '# 关于Ta'
      const content = String(text == null ? '' : text).trim()
      if (!content) return `${title}\n（空：实际不会注入这一节）`
      if (content.length > budget) {
        return `${title}\n${content.slice(0, budget)}\n…（超出预算的 ${content.length - budget} 字在注入时被截断）`
      }
      return `${title}\n${content}`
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
        return '还没有安装 IM Connect。安装后，在 IM Connect 新建一个工作目录为 TA 的家、预设为 ta、只开放私聊的账号，就能在 IM 里找到 TA。'
      }
      if (imCompatible(im)) return '已经有一个兼容的私聊账号，可以在 IM 里直接找 TA。'
      if (accounts.length === 0) {
        return '还没有 IM 会话。在 IM Connect 新建一个工作目录为 TA 的家、预设为 ta、只开放私聊的账号。'
      }
      return '检测到账号，但还没有全部满足条件。下面列出了每项原因；可以在 IM Connect 里调整，或新建一个兼容账号。'
    }

    /* ------------------------------------------------------------------ *
     * 插件
     * ------------------------------------------------------------------ */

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
                    ? 'Host 端可能还是旧版本，或 dsh-ta 没有挂载设置路由。升级并重启 DSH 后刷新页面。'
                    : `${(state && state.error) || '网络异常'}。请检查网络或 Host 服务后重试。`)))
        }

        /* -------------------------------------------------------------- *
         * 配置页 · 服务就绪条
         * -------------------------------------------------------------- */

        function ReadyStrip({ status, reme, im }) {
          const hasHome = Boolean(status && (status.existing || status.initialized))
          const items = [
            {
              key: 'home',
              label: '本地档案',
              tone: hasHome ? 'success' : 'idle',
              value: hasHome ? '已创建' : '未创建',
              detail: (status && status.home) || DEFAULT_HOME_PATH,
            },
            {
              key: 'reme',
              label: '长期记忆 ReMe',
              tone: remeTone(reme),
              value: describeRemeShort(reme),
              detail: (reme && reme.endpoint) || '地址未配置',
            },
            {
              key: 'im',
              label: 'IM',
              tone: imTone(im),
              value: describeImShort(im),
              detail: describeImSummary(im),
            },
          ]
          return h('div', { className: 'ta-ready', role: 'list', 'aria-label': '服务就绪情况' },
            items.map(item => h('div', {
              key: item.key,
              role: 'listitem',
              className: `ta-ready-item is-${item.tone}`,
            },
            h('span', { className: 'ta-dot', 'aria-hidden': true }),
            h('div', { className: 'ta-ready-text' },
              h('span', { className: 'ta-ready-label' }, item.label),
              h('span', { className: 'ta-ready-value' }, item.value),
              h('span', { className: 'ta-ready-detail', title: item.detail }, item.detail)))))
        }

        /* -------------------------------------------------------------- *
         * 配置页 · 长期记忆（ReMe）
         * -------------------------------------------------------------- */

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
            if (!isHttpUrl(value)) {
              config.showError('ReMe 地址必须是 http(s) URL，例如 http://127.0.0.1:2333。')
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
          config.phase === 'unavailable'
            ? h(Notice, {
                tone: 'warn',
                action: h(ActionButton, { onClick: config.reload }, '重新读取'),
              }, config.message || '配置服务不可用，暂时不能修改 ReMe 地址。')
            : null,
          config.phase === 'loading'
            ? h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取 ReMe 地址…')
            : null,
          ready
            ? h(Field, { label: 'ReMe 地址', hint: '默认 http://127.0.0.1:2333；只建议本机回环地址。' },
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
          config.error ? h(Notice, { tone: 'error' }, config.error) : null,
          config.message
            ? h(Notice, { tone: config.message.indexOf('已保存') !== -1 ? 'success' : 'info' }, config.message)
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

        /* -------------------------------------------------------------- *
         * 配置页 · IM 连接
         * -------------------------------------------------------------- */

        function ImCard({ status, im, integrationsState, refreshConnections, alive }) {
          const [testing, setTesting] = React.useState(false)
          const testingRef = React.useRef(false)
          const accounts = im && Array.isArray(im.accounts) ? im.accounts : []
          const home = status && status.home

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

          return h(Card, {
            title: 'IM 连接',
            description: '在飞书等 IM 里找到 TA；设置页只做只读检测，不会修改 IM 配置。',
            badge: h(Badge, { tone: imTone(im) }, describeImShort(im)),
          },
          h('p', { className: 'ta-text' }, imGuidance(im)),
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
                im && im.installed === false ? '没有安装 IM Connect。' : '还没有可用的 IM 会话。'),
          integrationsState && integrationsState.error
            ? h('p', { className: 'ta-hint' }, `上次检测失败：${integrationsState.error}`)
            : null,
          h('div', { className: 'ta-actions' },
            h(ActionButton, { disabled: testing, busy: testing, onClick: testConnection }, testing ? '检测中…' : '重新检测')))
        }

        /* -------------------------------------------------------------- *
         * 配置页 · TA 的家（折叠：初始化 / 转生）
         * -------------------------------------------------------------- */

        function HomeInitPanel({ call, alive, blocked, onBusyChange, onDone }) {
          const [homePath, setHomePath] = React.useState(DEFAULT_HOME_PATH)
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
              hint: `默认 ${DEFAULT_HOME_PATH}。可以输入绝对路径或 ~ 开头的路径。`,
            },
            h('input', {
              className: 'ta-input',
              value: homePath,
              placeholder: DEFAULT_HOME_PATH,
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
              placeholder: '~/TATA/home-2',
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
          const homePath = (status && status.home) || DEFAULT_HOME_PATH

          function handleDone(kind, result) {
            setOpen(false)
            const nextWarnings = result && Array.isArray(result.warnings) ? result.warnings.slice() : []
            if (kind === 'init') {
              if (result && result.adopted) nextWarnings.push('接管了已有目录；已有文件没有被覆盖')
              if (result && result.repairedMarker) nextWarnings.push('修复了损坏的 .ta-home 标记，旧文件已改名保留')
            }
            setWarnings(nextWarnings)
            setNotice(kind === 'init'
              ? 'TA 的家已创建。接下来到「人设」页写 SOUL 和 USER。'
              : result && result.oldHomeDeleted
                ? '转生完成。新家已就绪，旧家已删除；ReMe 长期记忆保留。'
                : '转生完成。新家已就绪，旧家保留；ReMe 长期记忆保留。')
            refreshAll()
          }

          return h(Card, {
            title: 'TA 的家 · 本地档案',
            description: '人格、日记和文件都保存在这里。路径一旦创建就锁定，换家只能走转生；长期记忆在 ReMe，不在这里。',
            badge: h(Badge, { tone: initialized ? 'success' : 'idle' },
              initialized ? '已初始化' : hasHome ? '待填写人设' : '未初始化'),
          },
          h('button', {
            type: 'button',
            className: 'ta-fold-head',
            'aria-expanded': open,
            onClick: () => setOpen(value => !value),
          },
          h('span', { className: 'ta-fold-icon', 'aria-hidden': true }, '🔒'),
          h('span', { className: 'ta-fold-path' }, homePath),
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
                      'TA 的家已经创建，但 SOUL 或 USER 还是空的。请到「人设」页补全人设，就可以完成设置。')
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

        /* -------------------------------------------------------------- *
         * 配置页 · 完成设置
         * -------------------------------------------------------------- */

        function CompletionCard({ status, integrations, onClose, blocked, personaDirty }) {
          const alive = useAlive()
          const [revealed, setRevealed] = React.useState(false)
          const [busy, setBusy] = React.useState(false)
          const [error, setError] = React.useState('')
          const busyRef = React.useRef(false)

          const initialized = Boolean(status && status.initialized)
          const hasHome = Boolean(status && (status.existing || status.initialized))
          const persona = (status && status.persona) || {}
          const reme = (integrations && integrations.reme) || (status && status.reme) || null
          const im = (integrations && integrations.im) || (status && status.im) || null
          const checks = [
            { key: 'home', ok: hasHome && status.writable !== false, label: 'TA 的家已创建且可写' },
            { key: 'soul', ok: Boolean(persona.soul), label: 'SOUL.md 非空' },
            { key: 'user', ok: Boolean(persona.user), label: 'USER.md 非空' },
          ]
          const missing = checks.filter(item => !item.ok)
          const canComplete = checks.every(item => item.ok) && !blocked && !personaDirty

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

          return h(Card, {
            title: '完成设置',
            description: '家、SOUL 和 USER 都准备好，就可以去找 TA。ReMe 和 IM 不阻塞完成。',
            badge: h(Badge, { tone: canComplete ? 'success' : 'idle' }, canComplete ? '可以完成' : '还差几步'),
          },
          h('ul', { className: 'ta-checklist' },
            checks.map(item => h('li', {
              key: item.key,
              className: `ta-check-item ${item.ok ? 'is-ok' : 'is-missing'}`,
            },
            h('span', { className: 'ta-check-mark', 'aria-hidden': true }, item.ok ? '✓' : '·'),
            h('span', null, item.label)))),
          missing.length > 0
            ? h('p', { className: 'ta-hint' },
                `还差：${missing.map(item => item.label).join('、')}。${initialized ? '补齐后即可完成设置。' : '先展开「TA 的家」创建本地档案。'}`)
            : h('p', { className: 'ta-hint' }, 'ReMe 和 IM 可以稍后再接，不会阻塞完成设置。'),
          personaDirty
            ? h(Notice, { tone: 'warn' }, '人设有未保存的修改：先到「人设」页保存，再完成设置。')
            : null,
          h('div', { className: 'ta-actions' },
            h(ActionButton, {
              variant: 'primary',
              disabled: !canComplete || revealed,
              onClick: () => setRevealed(true),
            }, revealed ? '已完成设置' : '完成设置')),
          revealed && canComplete
            ? h('div', { className: 'ta-complete-box' },
                h('h4', { className: 'ta-subtitle' }, 'TA 已经可以入住了'),
                h('dl', { className: 'ta-facts' },
                  h(Fact, { label: '本地档案', value: (status && status.home) || '（未知路径）' }),
                  h(Fact, {
                    label: 'SOUL',
                    value: `${Number(persona.soulChars) || 0} / ${Number(persona.soulBudget) || DEFAULT_PERSONA_BUDGETS.soul} 字`,
                  }),
                  h(Fact, {
                    label: 'USER',
                    value: `${Number(persona.userChars) || 0} / ${Number(persona.userBudget) || DEFAULT_PERSONA_BUDGETS.user} 字`,
                  }),
                  h(Fact, { label: 'ReMe', value: describeReme(reme) }),
                  h(Fact, { label: 'IM', value: describeIm(im) })),
                h('p', { className: 'ta-hint' }, '打开 TA 的工作区开始聊天。ReMe 或 IM 还没接好也不影响现在使用。'),
                h('div', { className: 'ta-actions' },
                  h(ActionButton, { variant: 'primary', busy, onClick: findTa }, busy ? '正在打开…' : '去找 TA'),
                  h(ActionButton, { disabled: busy, onClick: () => setRevealed(false) }, '稍后再说')),
                error ? h(Notice, { tone: 'error' }, error) : null)
            : null)
        }

        /* -------------------------------------------------------------- *
         * 配置页
         * -------------------------------------------------------------- */

        function ConfigPage({
          status, statusState, integrations, integrationsState,
          call, alive, refreshAll, refreshConnections,
          config, blocked, personaDirty, onBusyChange, onClose, onRetryStatus,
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
              description: '本地档案保存 TA 的人格和文件，长期记忆保存在 ReMe。ReMe 和 IM 都可以稍后再接，不影响聊天。',
            }),
            h(ReadyStrip, { status, reme, im }),
            h('div', { className: 'ta-grid ta-grid--2' },
              h(RemeCard, { reme, config, refreshConnections, alive }),
              h(ImCard, { status, im, integrationsState, refreshConnections, alive })),
            h(HomeCard, {
              status,
              call,
              alive,
              refreshAll,
              blocked,
              personaDirty,
              onBusyChange,
            }),
            h(CompletionCard, {
              status,
              integrations,
              onClose,
              blocked,
              personaDirty,
            }))
        }

        /* -------------------------------------------------------------- *
         * 人设页
         * -------------------------------------------------------------- */

        function PersonaFieldCard({
          field, title, description, budget, status, resource, reload, call, alive,
          blocked, hasHome, onDirtyChange, onSaved,
        }) {
          const data = resource.data
          const version = resource.version || 0
          const [draft, setDraft] = React.useState('')
          const [baseline, setBaseline] = React.useState({ content: '', revision: '' })
          const [hydrated, setHydrated] = React.useState(false)
          const [previewOpen, setPreviewOpen] = React.useState(false)
          const [saving, setSaving] = React.useState(false)
          const [saveError, setSaveError] = React.useState('')
          const [conflict, setConflict] = React.useState(false)
          const [notice, setNotice] = React.useState('')
          const [warnings, setWarnings] = React.useState([])
          const [budgetFromSave, setBudgetFromSave] = React.useState(null)
          const savingRef = React.useRef(false)
          const syncedRef = React.useRef(-1)
          const forceReloadRef = React.useRef(false)
          const draftRef = React.useRef('')
          const baselineRef = React.useRef({ content: '', revision: '' })
          draftRef.current = draft
          baselineRef.current = baseline

          const fileName = field === 'soul' ? 'SOUL.md' : 'USER.md'
          const revisionKey = field === 'soul' ? 'soulRevision' : 'userRevision'
          const effectiveBudget = Number(budgetFromSave) || Number(budget) || DEFAULT_PERSONA_BUDGETS[field]
          const dirty = Boolean(data) && hydrated && draft !== baseline.content
          const loading = !data && resource.phase === 'loading'
          const failed = !data && (resource.phase === 'error' || resource.phase === 'unavailable')
          const disabled = !hasHome || !data || saving || !hydrated || blocked
          const overBudget = draft.length > effectiveBudget
          const overMax = draft.length > PERSONA_MAX_CHARS

          React.useEffect(() => {
            if (typeof onDirtyChange === 'function') onDirtyChange(field, dirty)
          }, [dirty, field, onDirtyChange])

          React.useEffect(() => {
            if (!data) return
            if (syncedRef.current === version) return
            const dirtyNow = hydrated && draftRef.current !== baselineRef.current.content
            if (dirtyNow && !forceReloadRef.current) {
              // 另一个编辑器或外部刷新：不要覆盖当前草稿。
              syncedRef.current = version
              return
            }
            const content = typeof data[field] === 'string' ? data[field] : ''
            const revision = String(data[revisionKey] || '')
            setDraft(content)
            setBaseline({ content, revision })
            setHydrated(true)
            setPreviewOpen(false)
            setSaveError('')
            setConflict(false)
            setNotice('')
            setWarnings([])
            syncedRef.current = version
            forceReloadRef.current = false
          }, [data, version, field, revisionKey, hydrated])

          function update(value) {
            if (savingRef.current) return
            setDraft(value)
            setPreviewOpen(false)
            setSaveError('')
            setConflict(false)
            setNotice('')
            setWarnings([])
          }

          function reloadPersona() {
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

          async function save() {
            if (!hasHome || !data || savingRef.current || blocked) return
            if (overMax) {
              setSaveError(`${fileName} 最多 ${PERSONA_MAX_CHARS} 字（当前 ${draft.length} 字），保存会被拒绝。`)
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
                body: { field, content: submittedContent, revision: submittedRevision },
              })
              if (!alive.current) return
              const nextRevision = saved && typeof saved.revision === 'string' && saved.revision
                ? saved.revision
                : submittedRevision
              setBaseline({ content: submittedContent, revision: nextRevision })
              if (saved && saved.budgets && saved.budgets[field] != null) {
                const nextBudget = Number(saved.budgets[field])
                if (nextBudget > 0) setBudgetFromSave(nextBudget)
              }
              const nextWarnings = saved && Array.isArray(saved.warnings) ? saved.warnings : []
              setWarnings(nextWarnings)
              setPreviewOpen(false)
              setNotice(nextWarnings.length > 0
                ? '已保存；请留意上方预算提示。'
                : '已保存。之后开始的会话会使用更新后的内容。')
              if (typeof onSaved === 'function') onSaved(field)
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

          return h(Card, {
            title,
            description,
            badge: h('span', { className: 'ta-file-badge' }, fileName),
          },
          !hasHome ? h(Notice, { tone: 'info' }, '先创建 TA 的家，之后才能编辑人设。') : null,
          data && resource.error
            ? h(Notice, {
                tone: 'warn',
                action: h(ActionButton, { onClick: reloadPersona }, '重新加载'),
              }, `人设刷新失败：${resource.error}（显示的是上次读取的内容）`)
            : null,
          failed
            ? h(Notice, {
                tone: resource.phase === 'unavailable' ? 'warn' : 'error',
                action: h(ActionButton, { onClick: reloadPersona }, '重新加载'),
              }, `${resource.phase === 'unavailable' ? '人设接口不可用' : '人设读取失败'}：${resource.error || '请重试。'}`)
            : null,
          loading
            ? h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取…')
            : null,
          h('textarea', {
            className: 'ta-textarea ta-textarea--tall',
            rows: 10,
            value: draft,
            placeholder,
            disabled,
            'aria-label': `${title}（${fileName}）`,
            onChange: event => update(event.target.value),
          }),
          h('div', { className: 'ta-counter' },
            h('span', { className: overBudget ? 'ta-counter-warn' : 'ta-muted' }, `${draft.length} / ${effectiveBudget} 字`),
            overBudget
              ? h('span', { className: 'ta-counter-warn' },
                  `超出预算 ${draft.length - effectiveBudget} 字，实际注入时只使用前 ${effectiveBudget} 字`)
              : null,
            !draft.length && data && hasHome
              ? h('span', { className: 'ta-counter-warn' }, '必填：完成设置前需要填写')
              : null,
            overMax
              ? h('span', { className: 'ta-counter-error' }, `超过 ${PERSONA_MAX_CHARS} 字上限，无法保存`)
              : null,
            dirty ? h('span', { className: 'ta-counter-warn' }, '有未保存修改') : null),
          h('div', { className: 'ta-actions' },
            h(ActionButton, {
              variant: 'primary',
              disabled: !dirty || disabled,
              busy: saving,
              onClick: save,
            }, saving ? '保存中…' : `保存 ${fileName}`),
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
          blocked
            ? h(Notice, { tone: 'info' }, 'TA 正在转生中，人设暂时不能保存；操作完成后会自动恢复。')
            : null,
          previewOpen
            ? h('div', { className: 'ta-preview-box' },
                h('h4', { className: 'ta-subtitle' }, '保存后实际注入内容'),
                h('p', { className: 'ta-hint' }, `按注入顺序预览这一个字段。预算 ${effectiveBudget} 字；超出预算的部分不会注入。`),
                h('pre', { className: 'ta-preview' }, buildPersonaFieldPreview(field, draft, effectiveBudget)),
                h('div', { className: 'ta-actions' },
                  h(ActionButton, {
                    variant: 'primary',
                    busy: saving,
                    disabled,
                    onClick: save,
                  }, saving ? '保存中…' : `保存 ${fileName}`),
                  h(ActionButton, { disabled: saving, onClick: () => setPreviewOpen(false) }, '返回修改')))
            : null,
          conflict
            ? h(Notice, {
                tone: 'error',
                action: h(ActionButton, { onClick: reloadPersona }, '重新加载'),
              }, '这个文件已被其他会话修改。请先重新加载，再保存；当前草稿已保留。')
            : null,
          saveError ? h(Notice, { tone: 'error' }, saveError) : null,
          warnings.length > 0
            ? h(Notice, { tone: 'warn' }, `预算提示：${warnings.join('；')}`)
            : null,
          notice ? h(Notice, { tone: 'success' }, notice) : null)
        }

        function PersonaPage({
          status, statusState, resource, reload, call, alive, blocked, onDirtyChange, onSaved, onRetryStatus,
        }) {
          if (!status) {
            return h(LoadPlaceholder, {
              overline: 'PERSONA',
              title: '人设',
              description: 'TA 是谁和关于你，分开编辑、分别保存。',
              state: statusState,
              onRetry: onRetryStatus,
            })
          }
          const hasHome = Boolean(status.existing || status.initialized)
          const data = resource.data
          const personaStatus = status.persona || {}
          const budgets = {
            soul: Number(data && data.budgets && data.budgets.soul)
              || Number(personaStatus.soulBudget)
              || DEFAULT_PERSONA_BUDGETS.soul,
            user: Number(data && data.budgets && data.budgets.user)
              || Number(personaStatus.userBudget)
              || DEFAULT_PERSONA_BUDGETS.user,
          }
          return h('div', { className: 'ta-page' },
            h(PageHeader, {
              overline: 'PERSONA',
              title: '人设',
              description: 'TA 是谁（SOUL）和关于你（USER）分开编辑、分别保存；保存一个不会影响另一个。',
            }),
            h('div', { className: 'ta-grid ta-grid--2' },
              h(PersonaFieldCard, {
                field: 'soul',
                title: 'TA 是谁',
                description: 'SOUL.md：TA 的人格底色、在意的事和说话方式。',
                budget: budgets.soul,
                status,
                resource,
                reload,
                call,
                alive,
                blocked,
                hasHome,
                onDirtyChange,
                onSaved,
              }),
              h(PersonaFieldCard, {
                field: 'user',
                title: '关于你',
                description: 'USER.md：关于你的事，TA 会一直记得。',
                budget: budgets.user,
                status,
                resource,
                reload,
                call,
                alive,
                blocked,
                hasHome,
                onDirtyChange,
                onSaved,
              })))
        }

        /* -------------------------------------------------------------- *
         * 状态页（纯只读）
         * -------------------------------------------------------------- */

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

        function StatusPage({ status, statusState, integrations, onRetry }) {
          if (!status) {
            return h(LoadPlaceholder, {
              overline: 'STATUS',
              title: '状态',
              description: 'TA 的只读运行状态。',
              state: statusState,
              onRetry,
            })
          }
          const overall = overallStatus(status)
          const persona = status.persona || {}
          const generated = status.generated || {}
          const reme = (integrations && integrations.reme) || status.reme || null
          const im = (integrations && integrations.im) || status.im || null
          const soulChars = Number(persona.soulChars) || 0
          const userChars = Number(persona.userChars) || 0
          const soulBudget = Number(persona.soulBudget) || DEFAULT_PERSONA_BUDGETS.soul
          const userBudget = Number(persona.userBudget) || DEFAULT_PERSONA_BUDGETS.user
          const diaryCount = Number(generated.diaryCount) || 0
          const hasHome = Boolean(status.existing || status.initialized)

          return h('div', { className: 'ta-page' },
            h(PageHeader, {
              overline: 'STATUS',
              title: '状态',
              description: '只读统计：生命周期、本地档案、人设、生成物和连接情况。这里不会修改任何内容。',
            }),
            h('div', { className: 'ta-status-hero' },
              h(Badge, { tone: overall.tone }, overall.label),
              h('span', { className: 'ta-muted' }, overall.hint)),
            h('div', { className: 'ta-grid ta-grid--2' },
              h(Card, { title: '本地档案', description: 'TA 的人格、日记和本地文件。' },
                h('dl', { className: 'ta-facts' },
                  h(Fact, { label: '路径', value: hasHome && status.home ? `🔒 ${status.home}` : '尚未创建' }),
                  h(Fact, { label: '生命周期', value: status.lifecycle === 'reincarnating' ? '转生中' : status.initialized ? '已初始化' : hasHome ? '待填写人设' : '未初始化' }),
                  h(Fact, { label: '可写', value: status.writable === false ? '不可写' : status.writable === true ? '可写' : '未知' }),
                  h(Fact, { label: '标记', value: status.homeMarked === false ? '缺少 .ta-home（会自动补写）' : '正常' }))),
              h(Card, { title: '人设', description: 'SOUL.md 与 USER.md 的字数与预算。' },
                h(UsageBar, { label: 'SOUL', value: soulChars, budget: soulBudget }),
                h(UsageBar, { label: 'USER', value: userChars, budget: userBudget })),
              h(Card, { title: '生成物', description: '由夜间回顾自动生成，只读展示。' },
                h('dl', { className: 'ta-facts' },
                  h(Fact, { label: 'MEMORY.md', value: generated.memory ? '已生成' : '尚未生成' }),
                  h(Fact, { label: 'self/', value: generated.self ? '已生成' : '尚未生成' }),
                  h(Fact, { label: '日记', value: `${diaryCount} 篇${generated.latestDiary ? ` · 最新 ${generated.latestDiary}` : ''}` }))),
              h(Card, { title: '连接', description: 'ReMe 和 IM 都是可选的。' },
                h('div', { className: 'ta-status-line' },
                  h(Badge, { tone: remeTone(reme) }, describeRemeShort(reme)),
                  h('span', { className: 'ta-muted' }, (reme && reme.endpoint) || '地址未配置')),
                h('div', { className: 'ta-status-line' },
                  h(Badge, { tone: imTone(im) }, describeImShort(im)),
                  h('span', { className: 'ta-muted' }, describeImSummary(im))),
                h('p', { className: 'ta-hint' }, 'ReMe 和 IM 不阻塞聊天与完成设置。'))),
            h(UsageCard, null))
        }

        /* -------------------------------------------------------------- *
         * 高级页（configForms）
         * -------------------------------------------------------------- */

        function AdvancedPage({ config }) {
          const draft = config.draft
          const ready = config.phase === 'ready' && Boolean(draft)
          const saving = config.saving
          const jurisdictionArray = parseJurisdictions(config.jurisdictionText)
          const dirty = Boolean(draft && config.baseline) && (
            ADVANCED_FIELDS.some(name => JSON.stringify(draft[name]) !== JSON.stringify(config.baseline[name]))
            || JSON.stringify(jurisdictionArray) !== JSON.stringify(config.baseline.jurisdictions))

          async function saveAdvanced() {
            if (!ready || saving) return
            const target = { ...draft, jurisdictions: jurisdictionArray }
            if (target.jurisdictions.length === 0) {
              config.showError('至少保留一个只读辖区。')
              return
            }
            if (target.jurisdictions.some(root => root === '/' || root === '~')) {
              config.showError('辖区不能是 / 或 ~。')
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
            for (const clock of [target.heartbeatActiveStart, target.heartbeatActiveEnd, target.jurisdictionOutingTime]) {
              if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(clock))) {
                config.showError(`时间格式应为 HH:MM，当前是 ${clock}。`)
                return
              }
            }
            try {
              new Intl.DateTimeFormat('en-US', { timeZone: target.timezone })
            } catch {
              config.showError(`无效时区：${target.timezone}。`)
              return
            }
            await config.save({ fields: ADVANCED_FIELDS, target, successMessage: '已保存。配置已即时生效。' })
          }

          function restoreDefaults() {
            if (!draft || saving) return
            const next = { ...draft }
            for (const name of ADVANCED_FIELDS) {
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
              description: '通常不需要修改。这里的设置写入当前 profile，保存后即时生效；家路径和 ReMe 数据目录不在普通设置里。',
            }),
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
                  h(Card, { title: '夜间回顾' },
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
                      label: '22:45 辖区人格化查看',
                      hint: '由 TA 自己读当天文件和对话，写一份辖区出门记录，供回顾使用。',
                      checked: Boolean(draft.jurisdictionOutingEnabled),
                      disabled: saving,
                      onChange: value => config.update('jurisdictionOutingEnabled', value),
                    }),
                    h(Field, { label: '辖区查看时间', hint: '24 小时制，例如 22:45。' },
                      textInput('jurisdictionOutingTime', '22:45'))),
                  h(Card, { title: '主动消息' },
                    h(Toggle, {
                      label: '启用心跳',
                      hint: '默认关闭。开启后只在活跃时段、inbox 非空时创建 life 会话。',
                      checked: Boolean(draft.heartbeatEnabled),
                      disabled: saving,
                      onChange: value => config.update('heartbeatEnabled', value),
                    }),
                    h(Field, { label: '活跃开始' }, textInput('heartbeatActiveStart', '08:00')),
                    h(Field, { label: '活跃结束' }, textInput('heartbeatActiveEnd', '23:00'))),
                  h(Card, { title: '只读辖区', description: 'TA 可以只读访问的目录。' },
                    h(Field, { label: '辖区列表', hint: '每行一个根目录；不能填 / 或 ~。' },
                      h('textarea', {
                        className: 'ta-textarea',
                        rows: 4,
                        value: config.jurisdictionText,
                        disabled: saving,
                        onChange: event => config.setJurisdictionText(event.target.value),
                      }))),
                  h(Card, { title: '时区' },
                    h(Field, { label: 'IANA 时区', hint: '例如 Asia/Shanghai。' },
                      textInput('timezone', 'Asia/Shanghai'))),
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
          if (error) {
            return h(Card, { title: '花销', description: 'DSH agent 估算；ReMe 自己的调用不在范围内。' },
              h(Notice, { tone: 'warn' }, `花销接口暂不可用：${error}`))
          }
          if (!report) {
            return h(Card, { title: '花销', description: 'DSH agent 估算；ReMe 自己的调用不在范围内。' },
              h('p', { className: 'ta-muted', role: 'status', 'aria-busy': 'true' }, '正在读取花销…'))
          }
          const money = value => value == null
            ? '—'
            : `${report.currency === 'CNY' || report.currency == null ? '¥' : `${report.currency} `}${Number(value).toFixed(3)}`
          const tokens = value => Number(value || 0).toLocaleString('zh-CN')
          const total = report.total || { tokens: {}, costCny: null }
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
            h('a', { href: '/api/dsh-ta/usage/export.json', className: 'ta-link' }, '导出 JSON')),
          h('div', { className: 'ta-usage-rows' },
            ...Object.entries(report.byCategory || {}).map(([name, value]) => h('div', {
              key: name,
              className: 'ta-usage-row',
            },
            h('span', null, name),
            h('span', null,
              `${money(value.costCny)} · ${tokens(Object.values(value.tokens || {}).reduce((a, b) => a + Number(b || 0), 0))} tok`)))))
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
            return h('span', {
              role: 'alert',
              style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, inherit)' },
            }, block?.error?.message || '表情发送失败')
          }
          return h('span', { style: { fontSize: 12, opacity: 0.7 } },
            value?.text ? `表情已发送 · ${value.text}` : '表情已发送')
        }

        /* -------------------------------------------------------------- *
         * 侧栏入口
         * -------------------------------------------------------------- */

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
          h('path', {
            d: 'M12 9.2l.65 1.8 1.8.65-1.8.65-.65 1.8-.65-1.8-1.8-.65 1.8-.65z',
            strokeWidth: 1.4,
          }))
        }

        /* -------------------------------------------------------------- *
         * 设置面板
         * -------------------------------------------------------------- */

        function TaSettings(props) {
          const { call, alive } = useApi()
          const [statusState, reloadStatus] = useResource('/status', call, alive)
          const [personaState, reloadPersona] = useResource('/persona', call, alive)
          const [integrationsState, reloadIntegrations] = useResource('/integrations', call, alive)
          const [tab, setTab] = React.useState('config')
          const [operationBusy, setOperationBusy] = React.useState(false)
          const [dirtyMap, setDirtyMap] = React.useState({ soul: false, user: false })
          const remeConfig = useConfigForm(configForms)
          const advancedConfig = useConfigForm(configForms)

          const refreshAll = React.useCallback(() => {
            void reloadStatus()
            void reloadPersona()
            void reloadIntegrations()
          }, [reloadStatus, reloadPersona, reloadIntegrations])

          const refreshConnections = React.useCallback(async () => {
            await Promise.allSettled([reloadStatus(), reloadIntegrations()])
          }, [reloadStatus, reloadIntegrations])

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
          const personaDirty = Boolean(dirtyMap.soul || dirtyMap.user)
          const onClose = props && typeof props.close === 'function' ? props.close : undefined

          function changeTab(next) {
            remeConfig.clearNotices()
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
                config: remeConfig,
                blocked,
                personaDirty,
                onBusyChange: setOperationBusy,
                onClose,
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
                onRetry: () => { void reloadStatus() },
              })),
            h(Panel, { id: 'ta-panel-advanced', labelledBy: 'ta-tab-advanced', active: tab === 'advanced' },
              h(AdvancedPage, { config: advancedConfig })))
        }

        /* -------------------------------------------------------------- *
         * Slot 注册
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
