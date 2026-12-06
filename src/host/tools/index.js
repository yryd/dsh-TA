import { isMaintenanceSession, isTaSession } from '../gates.js'
import { stickerTool } from '../stickers/tool.js'
import { createOutingTools } from './outing.js'
import { createReadTools } from './read.js'
import { createWriteTools } from './write.js'
import { stringTool } from './shared.js'

const SAFE_INHERITED_TOOLS = [
  'read',
  'read_image',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'ask_user_question',
]

const toolSets = new Map()

/**
 * 当前会话实际注册的 ta_* 工具名，供能力段生成使用。
 * 只读注册表，不创建工具，也不依赖具体工具实现。
 */
export function registeredTaToolNames(ctx, session) {
  const id = session?.id ?? session?.header?.id
  if (typeof id !== 'string' || id.length === 0) return []
  try {
    const agent = ctx?.agents?.get?.(id)
    const tools = agent?.ctx?.tools?.getAll?.(agent)
    if (!Array.isArray(tools)) return []
    return [...new Set(tools
      .map(tool => tool?.name)
      .filter(name => typeof name === 'string' && name.startsWith('ta_')))]
      .sort()
  } catch {
    return []
  }
}

function buildTools(ctx, config) {
  const tools = [
    ...createReadTools(ctx, config),
    ...createWriteTools(ctx, config),
    ...createOutingTools(ctx, config),
  ]
  const sticker = stickerTool(ctx, config)
  if (sticker) tools.push(sticker)
  return tools
}


function maintenanceTool(runtime) {
  return stringTool(
    'ta_maintenance_run',
    'Run the deterministic TA maintenance pipeline once (collect, emotion, diary, RECENT, weekly self/认识 when due). This is the only allowed action in a maintenance trigger session.',
    { type: 'object', additionalProperties: false, properties: {} },
    async (_args, exec) => {
      if (!runtime) return '回顾运行时不可用。'
      const sessionId = exec?.agent?.session?.id
      const started = runtime.runMaintenanceNow({ reason: 'schedule', triggerSessionId: sessionId })
      if (!started?.started) return `回顾未启动：${started?.reason ?? 'unknown'}`
      const result = await runtime.whenIdle()
      return JSON.stringify({
        runId: result?.runId ?? started.runId,
        status: result?.status ?? 'unknown',
        success: result?.success === true,
        stages: Array.isArray(result?.stages)
          ? result.stages.map(stage => ({ stage: stage.stage, status: stage.status }))
          : [],
      })
    },
  )
}

export function buildMaintenanceTools(runtime) {
  return [maintenanceTool(runtime)]
}

export function disposeToolSet(agentId) {
  const disposers = toolSets.get(agentId)
  if (!disposers) return
  toolSets.delete(agentId)
  for (const dispose of disposers) {
    try {
      dispose()
    } catch {
      /* already unwound */
    }
  }
}

function hasTool(agent, name) {
  try {
    return agent.ctx.tools.get(name, agent) !== undefined
  } catch {
    return false
  }
}

function presetOf(ctx, session) {
  try {
    return ctx?.agentPresets?.presetForSession?.(session)
  } catch {
    return undefined
  }
}

export function syncAgent(ctx, agent, config, runtime) {
  if (!agent?.session) return
  const maintenance = isMaintenanceSession(ctx, agent.session, config)
  const want = maintenance || isTaSession(ctx, agent.session, config)
  const existing = toolSets.get(agent.id)
  if (want && !existing) {
    if (maintenance) {
      const disposers = []
      for (const tool of buildMaintenanceTools(runtime)) {
        if (hasTool(agent, tool.name)) continue
        try {
          disposers.push(agent.ctx.tools.register(tool))
        } catch {
          /* 维护工具注册失败时不注册其他工具 */
        }
      }
      try {
        disposers.push(agent.ctx.tools.restrict({ allow: ['ta_maintenance_run'] }))
      } catch {
        /* restriction is best effort */
      }
      toolSets.set(agent.id, disposers)
      return
    }
    // 0.4 只保留 ta 预设；旧 ta-review 会话不再注册任何写工具。
    if (presetOf(ctx, agent.session) !== 'ta') return
    const disposers = []
    for (const tool of buildTools(ctx, config)) {
      if (hasTool(agent, tool.name)) continue
      try {
        disposers.push(agent.ctx.tools.register(tool))
      } catch {
        /* 单个工具注册失败不阻塞其他工具 */
      }
    }
    const sticker = stickerTool(ctx, config)
    if (sticker && !hasTool(agent, sticker.name)) {
      try {
        disposers.push(agent.ctx.tools.register(sticker))
      } catch {
        /* sticker is optional */
      }
    }
    // A preset only adds tools; root/MCP/office/terminal tools remain inherited.
    // Restrict the inherited surface to the read-only allowlist.
    try {
      disposers.push(agent.ctx.tools.restrict({ allow: SAFE_INHERITED_TOOLS }))
    } catch {
      /* restriction is best effort */
    }
    toolSets.set(agent.id, disposers)
    try {
      const permission = ctx.get('permissionPresets')
      if (permission?.current && permission?.set && permission.current(agent.session) !== config.permissionPreset) {
        permission.set(agent.session, config.permissionPreset)
      }
    } catch {
      /* permission service unavailable; account preset still applies */
    }
  } else if (!want && existing) {
    disposeToolSet(agent.id)
  }
}

export function disposeAgent(config, agent) {
  disposeToolSet(agent.id)
}
