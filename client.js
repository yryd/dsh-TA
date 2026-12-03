window.__ModuleLoader__.load({
  id: 'dsh-ta',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const DEFAULTS = {
      taHome: '~/TATA/home',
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
    }

    const FIELD_KEYS = [
      'taHome',
      'remeEndpoint',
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
    ]

    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '7px 9px',
      border: '1px solid var(--dsw-alias-border-l4, var(--dsw-alias-border-l1, rgba(127,127,127,.28)))',
      borderRadius: 7,
      background: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.06))',
      color: 'inherit',
      font: 'inherit',
      fontSize: 13,
    }

    function parseJurisdictions(text) {
      return String(text ?? '').split(/\r?\n/).map(item => item.trim()).filter(Boolean)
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
            return typeof value?.taHome === 'string' && value.taHome ? value.taHome : DEFAULTS.taHome
          } catch {
            return DEFAULTS.taHome
          }
        }

        function TaEntry({ wide }) {
          const [busy, setBusy] = React.useState(false)
          const [error, setError] = React.useState('')

          async function openTa() {
            if (busy) return
            if (!uiWorkspace || !workspaces) {
              setError('会话服务未就绪')
              return
            }
            setBusy(true)
            setError('')
            try {
              const home = configuredHome()
              const suffix = home.replace(/^~\/?/, '').replace(/\/+$/, '')
              const workspace = workspaces?.list?.getSnapshot?.().items
                ?.find(item => item.path === home
                  || (suffix && item.path?.endsWith(`/${suffix}`)))
              if (!workspace) {
                setError(`没有找到 ${home} 工作区`)
                return
              }
              await uiWorkspace.openWorkspace(workspace.workspaceId, undefined, { agentPreset: 'ta' })
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : String(cause))
            } finally {
              setBusy(false)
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
              border: '1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1, rgba(127,127,127,.28)))',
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

        function Field({ label, hint, children }) {
          return h('label', {
            style: { display: 'grid', gap: 5, marginBottom: 15 },
          },
          h('span', { style: { fontSize: 13, fontWeight: 600 } }, label),
          children,
          hint ? h('span', {
            style: { fontSize: 11, lineHeight: 1.45, opacity: 0.62 },
          }, hint) : null)
        }

        function Toggle({ label, hint, checked, disabled, onChange }) {
          return h('label', {
            style: {
              display: 'flex',
              alignItems: 'flex-start',
              gap: 9,
              marginBottom: 12,
              cursor: disabled ? 'default' : 'pointer',
              opacity: disabled ? 0.55 : 1,
            },
          },
          h('input', {
            type: 'checkbox',
            checked: Boolean(checked),
            disabled,
            onChange: event => onChange(event.target.checked),
            style: { marginTop: 2, accentColor: 'var(--dsw-alias-brand-primary, #4d6bfe)' },
          }),
          h('span', null,
            h('span', { style: { display: 'block', fontSize: 13, fontWeight: 600 } }, label),
            hint ? h('span', {
              style: { display: 'block', marginTop: 2, fontSize: 11, lineHeight: 1.45, opacity: 0.62 },
            }, hint) : null))
        }

        function Section({ title, children }) {
          return h('section', {
            style: {
              padding: '15px 16px 2px',
              marginBottom: 14,
              border: '1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1, rgba(127,127,127,.2)))',
              borderRadius: 10,
              background: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.035))',
            },
          },
          h('h3', {
            style: { margin: '0 0 13px', fontSize: 13, letterSpacing: '.02em', opacity: 0.82 },
          }, title),
          children)
        }

        function TaSettings() {
          const [form, setForm] = React.useState(null)
          const [draft, setDraft] = React.useState({ ...DEFAULTS })
          const [baseline, setBaseline] = React.useState({ ...DEFAULTS })
          const [jurisdictionText, setJurisdictionText] = React.useState(DEFAULTS.jurisdictions.join('\n'))
          const [state, setState] = React.useState('loading')
          const [message, setMessage] = React.useState('')
          const saving = React.useRef(false)
          const editing = React.useRef(false)

          React.useEffect(() => {
            if (!configForms) {
              setState('unavailable')
              setMessage('配置服务不可用')
              return undefined
            }
            let bound
            let ready = false
            const timeout = setTimeout(() => {
              if (!ready) {
                setState('unavailable')
                setMessage('读取配置超时，请刷新页面重试')
              }
            }, 10000)
            try {
              bound = configForms.get('dsh-ta')
              setForm(bound)
            } catch (cause) {
              ready = true
              setState('unavailable')
              setMessage(cause instanceof Error ? cause.message : String(cause))
              return undefined
            }
            const read = () => {
              const snapshot = bound.getSnapshot()
              if (snapshot.status === 'unavailable') {
                ready = true
                setState('unavailable')
                setMessage('当前 profile 没有提供 dsh-ta 配置')
                return
              }
              if (snapshot.status === 'loading' && !snapshot.value) return
              if (snapshot.value && !saving.current && !editing.current) {
                const next = { ...DEFAULTS, ...snapshot.value }
                setDraft(next)
                setBaseline(next)
                setJurisdictionText((next.jurisdictions ?? DEFAULTS.jurisdictions).join('\n'))
                ready = true
                setState('ready')
              }
            }
            read()
            const unsubscribe = bound.subscribe(read)
            return () => {
              clearTimeout(timeout)
              unsubscribe()
            }
          }, [])

          const update = (field, value) => {
            if (saving.current) return
            editing.current = true
            setDraft(previous => ({ ...previous, [field]: value }))
            setMessage('')
            setState(previous => previous === 'error' ? 'ready' : previous)
          }

          const save = async () => {
            if (!form || saving.current) return
            const target = {
              ...draft,
              jurisdictions: parseJurisdictions(jurisdictionText),
            }
            target.taHome = String(target.taHome ?? '').trim()
            if (!target.taHome) {
              setState('error')
              setMessage('Ta 的家目录不能为空')
              return
            }
            if (target.taHome === '/' || target.taHome === '~') {
              setState('error')
              setMessage('Ta 的家目录不能是 / 或 ~')
              return
            }
            if (target.jurisdictions.length === 0) {
              setState('error')
              setMessage('至少保留一个只读辖区')
              return
            }
            if (target.jurisdictions.some(root => root === '/' || root === '~')) {
              setState('error')
              setMessage('辖区不能是 / 或 ~')
              return
            }
            if (!Number.isInteger(target.captureInterval) || target.captureInterval < 1 || target.captureInterval > 60) {
              setState('error')
              setMessage('捕获间隔必须是 1–60 的整数')
              return
            }
            try {
              const endpoint = new URL(target.remeEndpoint)
              if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('协议')
            } catch {
              setState('error')
              setMessage('ReMe 地址必须是 http(s) URL')
              return
            }
            for (const clock of [target.heartbeatActiveStart, target.heartbeatActiveEnd, target.jurisdictionOutingTime]) {
              if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) {
                setState('error')
                setMessage(`时间格式应为 HH:MM，当前是 ${clock}`)
                return
              }
            }
            try {
              new Intl.DateTimeFormat('en-US', { timeZone: target.timezone })
            } catch {
              setState('error')
              setMessage(`无效时区：${target.timezone}`)
              return
            }

            const snapshot = form.getSnapshot()
            if (snapshot.writable === false) {
              setState('error')
              setMessage('当前 profile 不允许写入配置')
              return
            }
            const changed = FIELD_KEYS.filter(field => JSON.stringify(target[field]) !== JSON.stringify(baseline[field]))
            if (changed.length === 0) {
              setState('ready')
              setMessage('没有修改')
              return
            }

            saving.current = true
            setState('saving')
            setMessage('')
            try {
              const ops = changed.map(field => ({ op: 'set', path: [field], value: target[field] }))
              const accepted = await form.mutate(ops, snapshot.revision)
              if (!accepted) throw new Error('宿主拒绝了这次配置写入')
              editing.current = false
              setDraft(target)
              setBaseline(target)
              setJurisdictionText(target.jurisdictions.join('\n'))
              setState('ready')
              setMessage('已保存。配置已即时生效。')
            } catch (cause) {
              setState('error')
              setMessage(cause instanceof Error ? cause.message : String(cause))
            } finally {
              saving.current = false
            }
          }

          const reset = () => {
            editing.current = false
            setDraft({ ...baseline })
            setJurisdictionText((baseline.jurisdictions ?? DEFAULTS.jurisdictions).join('\n'))
            setState('ready')
            setMessage('')
          }

          if (state === 'loading') {
            return h('div', { style: { padding: 24, fontSize: 13, opacity: 0.68 } }, '正在读取 Ta 配置…')
          }
          if (state === 'unavailable' || !form) {
            return h('div', { style: { maxWidth: 760, padding: '8px 4px' } },
              h('h2', { style: { margin: '0 0 8px', fontSize: 18 } }, 'TA 的家'),
              h('p', { style: { margin: 0, fontSize: 13, lineHeight: 1.6, opacity: 0.68 } },
                message || '当前 profile 没有提供 dsh-ta 配置，无法编辑。'),
              h('p', { style: { margin: '12px 0 0', fontSize: 12, lineHeight: 1.55, opacity: 0.56 } },
                '请先在 profile 中启用 dsh-ta 配置，然后刷新设置页。'))
          }

          const disabled = state === 'saving'
          const dirty = FIELD_KEYS.some(field => JSON.stringify(draft[field]) !== JSON.stringify(baseline[field]))
            || JSON.stringify(parseJurisdictions(jurisdictionText)) !== JSON.stringify(baseline.jurisdictions)
          const text = (field, placeholder) => h('input', {
            style: inputStyle,
            value: draft[field] ?? '',
            placeholder,
            disabled,
            onChange: event => update(field, event.target.value),
          })
          const number = (field, min, max) => h('input', {
            type: 'number',
            min,
            max,
            style: inputStyle,
            value: draft[field] ?? '',
            disabled,
            onChange: event => update(field, Number(event.target.value)),
          })

          return h('div', {
            style: { maxWidth: 760, padding: '8px 4px 28px', color: 'inherit' },
          },
          h('div', { style: { marginBottom: 18 } },
            h('h2', { style: { margin: '0 0 5px', fontSize: 18 } }, 'TA 的家'),
            h('p', {
              style: { margin: 0, fontSize: 12, lineHeight: 1.55, opacity: 0.64 },
            }, '身份、记忆、辖区与夜间回顾。保存会写入当前 profile；配置字段即时生效。')),
          h(UsageCard),

          state === 'error' ? h('div', {
            role: 'alert',
            style: {
              marginBottom: 14,
              padding: '9px 11px',
              border: '1px solid var(--dsw-alias-state-error-primary, rgba(220,80,80,.35))',
              borderRadius: 8,
              color: 'var(--dsw-alias-state-error-primary, #c44)',
              fontSize: 12,
              lineHeight: 1.45,
            },
          }, message || '配置不可用') : null,

          h(Section, { title: '位置' },
            h(Field, { label: 'Ta 的家', hint: '必须与 ta / ta-review 会话的工作目录一致。' },
              text('taHome', '~/TATA/home')),
            h(Field, { label: 'ReMe 地址', hint: '建议只指向本机回环地址；capture 会把对话写入这里。' },
              text('remeEndpoint', 'http://127.0.0.1:2333'))),

          h(Section, { title: '记忆与辖区' },
            h(Field, { label: '只读辖区', hint: '每行一个根目录；不能填 / 或 ~。' },
              h('textarea', {
                style: { ...inputStyle, minHeight: 64, resize: 'vertical', lineHeight: 1.5 },
                value: jurisdictionText,
                disabled,
                onChange: event => {
                  editing.current = true
                  setJurisdictionText(event.target.value)
                  setMessage('')
                  setState(previous => previous === 'error' ? 'ready' : previous)
                },
              })),
            h(Toggle, {
              label: '捕获完成的聊天',
              hint: '关闭后不把日常对话送入长期记忆。',
              checked: draft.captureEnabled,
              disabled,
              onChange: value => update('captureEnabled', value),
            }),
            h(Field, { label: '每几轮封一批', hint: '1–60。' },
              number('captureInterval', 1, 60))),

          h(Section, { title: '夜间回顾' },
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
              hint: '由 Ta 自己读当天文件和对话，写一份辖区出门记录，供回顾使用。',
              checked: draft.jurisdictionOutingEnabled,
              disabled,
              onChange: value => update('jurisdictionOutingEnabled', value),
            }),
            h(Field, { label: '辖区查看时间', hint: '24 小时制，例如 22:45。' },
              text('jurisdictionOutingTime', '22:45')),
            h(Field, { label: '时区' },
              text('timezone', 'Asia/Shanghai'))),

          h(Section, { title: '主动消息' },
            h(Toggle, {
              label: '启用心跳',
              hint: '默认关闭。开启后只在活跃时段、inbox 非空时创建 life 会话。',
              checked: draft.heartbeatEnabled,
              disabled,
              onChange: value => update('heartbeatEnabled', value),
            }),
            h(Field, { label: '活跃开始' }, text('heartbeatActiveStart', '08:00')),
            h(Field, { label: '活跃结束' }, text('heartbeatActiveEnd', '23:00'))),

          h('div', { style: { display: 'flex', alignItems: 'center', gap: 9, marginTop: 18 } },
          h('button', {
            type: 'button',
            onClick: save,
            disabled: disabled,
            style: {
              padding: '7px 14px',
              border: 0,
              borderRadius: 7,
              background: 'var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #4d6bfe))',
              color: 'var(--dsw-alias-label-primary-foreground, #fff)',
              font: 'inherit',
              fontSize: 12,
              fontWeight: 600,
              cursor: disabled ? 'default' : 'pointer',
              opacity: disabled ? 0.55 : 1,
            },
          }, state === 'saving' ? '保存中…' : '保存'),
          h('button', {
            type: 'button',
            onClick: reset,
            disabled,
            style: {
              padding: '7px 12px',
              border: '1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.28))',
              borderRadius: 7,
              background: 'transparent',
              color: 'inherit',
              font: 'inherit',
              fontSize: 12,
              cursor: disabled ? 'default' : 'pointer',
            },
          }, '还原修改'),
          (message || dirty) ? h('span', {
            role: 'status',
            'aria-live': 'polite',
            style: { fontSize: 11, opacity: 0.65 },
          }, message || '有未保存修改') : null))
        }

        function TaStickerCard({ block, phase }) {
          const [broken, setBroken] = React.useState(false)
          const text = Array.isArray(block?.content)
            ? block.content.find(part => part?.type === 'text')?.text
            : undefined
          let value
          try {
            value = typeof text === 'string' && text.startsWith('STICKER:')
              ? JSON.parse(text.slice('STICKER:'.length))
              : undefined
          } catch {
            value = undefined
          }
          if (phase === 'preparing' || phase === 'start') {
            return h('span', { style: { fontSize: 12, opacity: 0.65 } }, '正在准备表情…')
          }
          if (block?.isError) {
            return h('span', { role: 'alert', style: { fontSize: 12, color: 'var(--dsw-alias-state-error-primary, #d9534f)' } },
              block?.error?.message || text || '表情发送失败')
          }
          if (!value?.image || broken) {
            return h('span', { style: { fontSize: 12, opacity: 0.65 } }, value?.text || '表情图片不可用')
          }
          return h('figure', {
            style: {
              margin: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 0',
              minWidth: 0,
            },
          },
          h('img', {
            src: value.image,
            alt: value.text || 'Ta 的表情',
            loading: 'lazy',
            onError: () => setBroken(true),
            style: { width: 128, height: 128, objectFit: 'contain', borderRadius: 10, flex: '0 0 auto' },
          }),
          h('figcaption', { style: { fontSize: 12, opacity: 0.7, minWidth: 0, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' } }, value.text || ''))
        }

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
              marginBottom: 16,
              padding: '14px 16px',
              border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,.2))',
              borderRadius: 10,
              background: 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,.035))',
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
