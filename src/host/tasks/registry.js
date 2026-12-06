/**
 * 5 个任务的注册表：只描述任务是什么，不读取提示词/素材文件。
 *
 * 任务 = 触发 + 执行者 + 阶段 + 素材选择键 + 工具 + 提示词来源 + 输出。
 * 视图/素材选择/预览都以这里的定义为准，避免每个任务再长一套管道。
 */

export const TASK_GROUPS = [
  { id: 'conversation', title: '会话', description: '用户发起或自动触发的一段对话。' },
  { id: 'memory', title: '回顾与记录', description: '整理长期记忆与日记。' },
  { id: 'workspace', title: '工作区', description: '定时查看可读目录和对话。' },
  { id: 'outing', title: '外出', description: '带着方向去看赛博世界。' },
]

const PROMPT = {
  persona: {
    id: 'persona', title: '人格与记忆文件', type: 'core', editable: true, editor: 'persona',
    hint: 'SOUL、自我、RECENT、认识；称呼在人格段最后一行。',
  },
  capability: {
    id: 'capability', title: '能力边界', type: 'policy', editable: false,
    hint: '固定边界 + 当前注册的工具清单。',
  },
  memory: {
    id: 'memory', title: '记忆规则', type: 'policy', editable: false,
    hint: '固定规则 + 最近纠正。',
  },
  mood: {
    id: 'mood', title: '心情', type: 'data', editable: false,
    hint: '运行时状态，不是固定提示词。',
  },
  reviewSystem: {
    id: 'review.system', title: '回顾系统提示', type: 'pack', pack: 'review', editable: true,
    editor: 'review-prompts', hint: '判断/写作/情绪/日记四个系统提示；JSON 与正文契约只读。',
  },
  reviewTarget: {
    id: 'review.target', title: '回顾目标规则', type: 'pack', pack: 'review', editable: true,
    editor: 'review-prompts', hint: '每个目标的更新标准与写作上下文。',
  },
  outingScene: {
    id: 'outing.scene', title: '出门场景', type: 'pack', pack: 'outing', editable: true,
    editor: 'outing-prompts', hint: '深入/给定/随机/辖区四个场景；工具契约只读。',
  },
  outingRecord: {
    id: 'outing.record', title: '出门记录提示', type: 'pack', pack: 'outing', editable: true,
    editor: 'outing-prompts', hint: '所有场景共用的记录写作提示；记录契约只读。',
  },
  heartbeatScene: {
    id: 'scene.heartbeat', title: '心跳场景', type: 'code', editable: false,
    hint: '短指令：读 inbox；不需要行动就 NO_REPLY。',
  },
  sayScene: {
    id: 'scene.say', title: '主动消息场景', type: 'code', editable: false,
    hint: '直接输出发送文本，不允许调用工具。',
  },
  reviewTrigger: {
    id: 'scene.review', title: '回顾触发', type: 'code', editable: false,
    hint: '只允许调用 ta_maintenance_run。',
  },
}

export const TASK_DEFINITIONS = [
  {
    id: 'chat',
    title: '日常会话',
    group: 'conversation',
    order: 10,
    trigger: '用户发言 / 心跳 / 主动消息',
    executor: 'ta-session',
    description: '同一段 Ta 会话的常驻对话；心跳和主动消息是它的子模式。',
    modes: [
      { id: 'user', title: '用户对话', trigger: '用户发言' },
      { id: 'heartbeat', title: '心跳', trigger: '定时且 inbox 非空' },
      { id: 'say', title: '主动消息', trigger: 'Ta 调用 ta_say' },
    ],
    stages: [
      { id: 'chat', title: '会话', kind: 'session', optional: false, profileKey: null },
    ],
    tools: ['ta-session'],
    prompts: [PROMPT.persona, PROMPT.capability, PROMPT.memory, PROMPT.mood,
      PROMPT.heartbeatScene, PROMPT.sayScene],
    outputs: ['回复', 'NO_REPLY', '一句主动消息'],
    materials: { mode: 'none', hint: '不预注入素材；人格文件与工具由会话常驻提供。' },
  },
  {
    id: 'review',
    title: '回顾整理记忆',
    group: 'memory',
    order: 20,
    trigger: '23:00 自动 / 手动',
    executor: 'direct-llm',
    description: '按目标整理 RECENT、self、USER 与心情；判断 → 写作两阶段。',
    modes: [],
    stages: [
      { id: 'emotion', title: '情绪整理', kind: 'single', optional: true, profileKey: 'review.emotion' },
      { id: 'recent', title: '最近记着的事', kind: 'judgment-writing', optional: false, profileKey: 'review.recent' },
      { id: 'self', title: '对自己的理解', kind: 'judgment-writing', optional: 'weekly', profileKey: 'review.self' },
      { id: 'user', title: '对对方的认识', kind: 'judgment-writing', optional: 'weekly', profileKey: 'review.user' },
    ],
    tools: [],
    prompts: [PROMPT.reviewSystem, PROMPT.reviewTarget],
    outputs: ['RECENT-MEMORY.md', 'self/ME.md', '认识/USER.md', 'state/mood.json'],
    materials: { mode: 'selectable', keys: ['review.emotion', 'review.recent', 'review.self', 'review.user'] },
  },
  {
    id: 'diary',
    title: '日记书写',
    group: 'memory',
    order: 30,
    trigger: '同一次回顾运行',
    executor: 'direct-llm',
    description: '写当天日记；与回顾共用一次运行，但有自己的素材选择。',
    modes: [],
    stages: [
      { id: 'diary', title: '写日记', kind: 'single', optional: false, profileKey: 'diary' },
    ],
    tools: [],
    prompts: [PROMPT.reviewSystem, PROMPT.reviewTarget],
    outputs: ['diary/<日期>.md'],
    materials: { mode: 'selectable', keys: ['diary'] },
  },
  {
    id: 'workspace',
    title: '工作区调研',
    group: 'workspace',
    order: 40,
    trigger: '22:45 定时',
    executor: 'ta-session',
    description: '看当天可读目录与对话，写一份辖区出门记录；素材由工具读取。',
    modes: [],
    stages: [
      { id: 'jurisdiction', title: '辖区查看', kind: 'session', optional: false, profileKey: null },
    ],
    tools: ['ta_recent', 'ta_visit', 'ta_read_session', 'ta_outing_start', 'ta_outing_finish'],
    prompts: [PROMPT.persona, PROMPT.capability, PROMPT.memory, PROMPT.mood,
      PROMPT.outingScene, PROMPT.outingRecord],
    outputs: ['outings/*.md', 'inbox followup'],
    materials: {
      mode: 'tool',
      hint: '目录与对话由工具读取；当前固定当天，不预注入素材。',
    },
  },
  {
    id: 'outing',
    title: '外出',
    group: 'outing',
    order: 50,
    trigger: '自动计划 / 现在出门',
    executor: 'ta-session',
    description: '带方向去赛博世界探索；深入、给定、随机三个模式。',
    modes: [
      { id: 'deepen', title: '深入', trigger: '权重抽到深入或手动选择' },
      { id: 'given', title: '给定关键词', trigger: '下一次出门关键词' },
      { id: 'random', title: '随机候选', trigger: '权重抽到探索或点随机' },
    ],
    stages: [
      { id: 'deepen', title: '深入', kind: 'session', optional: false, profileKey: 'outing' },
      { id: 'given', title: '给定关键词', kind: 'session', optional: false, profileKey: 'outing' },
      { id: 'random', title: '随机候选', kind: 'session', optional: false, profileKey: 'outing' },
    ],
    tools: ['ta_outing_start', 'ta_outing_search', 'ta_outing_read', 'ta_outing_finish'],
    prompts: [PROMPT.persona, PROMPT.capability, PROMPT.memory, PROMPT.mood,
      PROMPT.outingScene, PROMPT.outingRecord],
    outputs: ['outings/*.md', 'inbox followup'],
    materials: { mode: 'selectable', keys: ['outing'] },
  },
]

const BY_ID = new Map(TASK_DEFINITIONS.map(task => [task.id, task]))

export function listTaskDefinitions() {
  return TASK_DEFINITIONS.slice()
}

export function getTaskDefinition(id) {
  const task = BY_ID.get(String(id ?? ''))
  if (!task) return null
  return task
}

export function taskSummary(task) {
  return {
    id: task.id,
    title: task.title,
    group: task.group,
    order: task.order,
    trigger: task.trigger,
    executor: task.executor,
    description: task.description,
    modes: task.modes.map(mode => ({ id: mode.id, title: mode.title, trigger: mode.trigger })),
    stages: task.stages.map(stage => ({
      id: stage.id,
      title: stage.title,
      kind: stage.kind,
      optional: stage.optional,
      profileKey: stage.profileKey,
    })),
    materialMode: task.materials.mode,
    outputs: task.outputs.slice(),
  }
}

export function listTaskSummaries() {
  return TASK_DEFINITIONS
    .slice()
    .sort((left, right) => left.order - right.order)
    .map(taskSummary)
}
