# Changelog

## 0.7.5 — 2026-12-08（未发布）

### 设置区展开

- 回顾与出门任务卡不再用名为“设置”的外层折叠包住回顾设置/出门探索内容。
- 去掉该折叠后，两块内容直接显示在任务卡内，卡片标题保留。

## 0.7.4 — 2026-12-08（未发布）

### 渐进折叠

- 所有任务卡默认收起，不再让日常会话单独默认展开。
- 完整提示词内部按 section 折叠；只有来自可编辑提示词的 section（回顾系统提示、目标规则、出门场景/记录）默认展开，SOUL、RECENT、工具面等内容项默认收起。
- 完整提示词、任务规则和 section 的展开状态保存于组件状态，刷新预览后保持原状态。
- 预览 section 增加 `editable` 标志，用于判断默认展开项。

## 0.7.3 — 2026-12-08（未发布）

### 移除纠正

- 删除 `ta_correction_record` 工具、`state/pending-corrections.json` 读写、`corrections` 内容项和 `correction` 素材类型。
- 回顾/日记采集不再包含纠正素材；用户需要时直接通过回顾整理。
- 旧 `state/pending-corrections.json` 不读取、不删除。

### 完整提示词与任务规则

- 预览中启用但没有内容的内容项仍显示 section，并标记为空；真实模型请求仍然省略空内容。
- 完整提示词默认折叠，summary 显示路径、字数和素材数；展开后可刷新。
- 任务规则只有存在可编辑路径规则时默认展开；公共固定规则放在内部折叠区。

### 测试

- 更新工具、素材、记录、任务默认内容和预览测试；新增空 section、折叠标记与“不再注册纠正工具”检查。

## 0.7.2 — 2026-12-07（未发布）

### 术语与结构

- 去掉“配方、透镜、运行规则、能力边界、记忆使用规则、四件套、消费账本”等比喻/抽象说法；当前 UI 改为“提示词组成、任务规则、完整提示词、保存设置、恢复默认设置”。
- 新增 `src/host/tasks/rules.js`：公共规则（能力与权限、记忆规则、完整性）和按调用路径生成的任务规则；`session`/`direct` 分开，review/diary 不注入工具规则。
- 删除独立的能力边界/记忆使用规则内容项和工具名清单；`ta_capabilities` 作为现场核对入口，工具面仍是实际工具定义。
- 预览返回 `rules` 视图；任务卡新增“任务规则”折叠区，按当前路径显示公共规则和本路径规则。
- SOUL 默认模板的“我遵守的规则”改为“我对自己的要求”；“不越过能力边界”从 SOUL 移除。

### 数据与 API

- 提示词组成改用 `state/task-prompt-layout.json`；旧 `state/task-compositions.json` 不再读取、不迁移、不删除。
- 任务路由改为 `/tasks/:id/prompt-layout` 与 `/prompt-layout/reset`；旧 `/composition` 路由不再提供。
- `capability`、`memory` 内容项合并为 `rules`；删除 `tools` 占位内容项。
- `draftApplied.composition` 改为 `draftApplied.layout`。

### 工具与契约

- `ta_search` 描述补充：长期记忆不自动注入、不要每轮检索、结果是证据、空结果不要编造。
- `ta_capabilities` 明确返回全部实际工具（含继承只读工具）。
- `ta_outing_finish` 描述/参数补充 seen、judgment、followups、untrusted 与记录含义；提示词里的记录契约缩短为工具参数指针。
- `ta_say`、`ta_recent`、`ta_visit`、`ta_read_session`、`ta_maintenance_run` 描述补充使用边界。

### 测试

- 新增任务规则、工具描述、字面化静态检查、旧文件/旧 API 不兼容测试。

## 0.7.1 — 2026-12-07（未发布）

### 数据安全与预览可信

- 消费账本改为请求边界证据：`composeJudgmentInput` / `composeWritingInput` / `composeDiaryInput` / `composeEmotionInput` 返回 `usedMaterialIds`，只记录实际进入该次请求的素材；日记/情绪的素材类型不再写死。
- 没有素材进入请求时不生成依赖证据的判断、日记或情绪产物；成功 artifact 的消费条目带 `step` 与 `verified: true`。
- 次日清理只删除有 `verified` 消费证据的旧出门原文；旧账本与来源不明条目一律保留。
- 任务预览改为只读当前快照：不 PUT 配方、不初始化历史索引、不推进游标或消费；可携带块/素材/提示词/主题草稿，仅用于本次响应。
- 取消设置页样例模式；预览按所选调用路径展示，标注 system/user/tool 角色、来源、工具真实名称描述、等待判断与隐藏候选数量。
- 外出给定主题进入预览草稿；保存后只影响下一次给定主题出门。

### 编辑器与提示词

- 编辑器文本纳入未保存脏检查；打开/保存带请求序号，慢响应不能覆盖新编辑器；409 保留本地草稿并并排显示服务器版本，不再沿用旧 revision 重试。
- 任务卡保留块勾选/排序，增加“查看哪条调用路径”选择器；回顾不再混排判断/写作，外出不再合计互斥分支。
- 删除未挂载的旧回顾/出门提示词编辑器、专用 helper 与死 CSS；后端提示词 API 保留。

### 出门与辖区生命周期

- 自动出门/现在出门/22:45 辖区在创建会话前持久化占位（`runId`、输入版本、主题、预算、会话绑定），创建失败释放占位与当天次数。
- 成功接管后幂等计次/消费一次；重复请求返回已有运行或 409。
- 提示词去掉“先调用 A、再调用 B、最后调用 C”的固定步骤；`ta_outing_finish` 保留为结构化输出通道，`ta_outing_start` 只用于普通对话中的手动出门。
- 跨午夜只重置每日次数，进行中的 active 由 `startedAt` 判断是否陈旧；辖区 marker 区分 pending/dispatched/failed/skipped，失败可用同一 `runId` 重试。

## 0.7.0 — 2026-12-06（未发布）

### 出门探索

- 出门域重构到 `src/host/outing/`：state / plan / history / record / cleanup / budget / seeds / providers；`state/outing.js` 的职责迁出，旧导出保留在 `state/index.js`
- 模式统一为 **深入（deepen）** 与 **探索（explore）**；`ta_outing_start` 参数从 `destination/purpose` 改为 `keyword/mode/source/intent`，旧记录的 `destination` 在读取时兼容为 `keyword`
- 每日计划 `state/outing-plan.json`：在有效时间窗内随机选一次、当天固定；默认窗口 09:00–21:30，并与 22:45 辖区、23:00 回顾取较早结束点，避免撞车；active/维护锁顺延，窗口结束记为 `skipped`
- 隐藏随机候选：用户点「随机」时生成并只存在宿主侧；自动探索在触发时生成。GET/API 只返回 `hasHiddenSeeds` / 数量 / 来源，不返回候选文本
- “下一次出门关键词”是一次性设置：只对下一次出门生效，start/finish/abort 后消费；当天计划跳过/失败时保留并跨天携带，不会按天重复
- 种子层：打包 15,000 词紧凑中文词库（jieba + THUOCL，298 KB，12 分类）；当下层支持 B 站热门、萌娘百科随机、知乎热榜（默认关）；自定义 URL/JSON 路径/Header；30 分钟缓存、超时隔离、失败回退语料；B 站带 UA/Referer 并检查 `code===0`，知乎按 UTF-8 优先 + GBK 回退
- 新增 `ta_outing_search` / `ta_outing_read`：通过 `ctx.get('web')` 的 search/fetch，`ta_outing_read` 做 HTML→正文提取；工具结果标为外部材料
- 出门记录 frontmatter 增加 `keyword/mode/source/seedSource/provider/cost_cny/budget_limit_cny/budget_status`；`id` 改为 `outing:<uuid>`；`collect.js` 判断前缀，不再产生 `outing:outing:*`
- `state/outing-history.json` 最近 20 条，首次从 `outings/*.md` 扫描初始化；旧记录兼容
- 金额预算：`outingBudgetEnabled` / 每日 / 单次 / 未定价 token 上限；pre-flight 汇总当天 `category=outing` 账本与 active 实时花费；内部出门会话挂实时 monitor，达到上限 `agent.cancel({kind:'user'})` 并写中止记录；未定价模型按 token 上限中止
- usage ledger：普通会话里调用过 `ta_outing_*` 的 turn 在 turn/end 记为 `outing`；内部出门/辖区会话仍按 `purpose: outing`
- `untrustedTools` / `captureExcludedTools` 默认加入 `ta_outing_search` / `ta_outing_read`

### 设置与 API

- 新增 `GET /api/dsh-ta/outing`、`PUT /outing/next`（兼容 `/outing/today`）、`POST/DELETE /outing/random`、`POST /outing/run`、`GET /outing/history`
- 高级页新增「出门 · 探索」卡片：自动开关、时间窗、下一次出门关键词 + 随机/清除、模式权重、随机来源、当下层、自定义 API、金额上限、今日/本次花费、今日计划与最近一次
- 关键词是一次性设置：只对下一次出门生效，start/finish/abort 后清空；当天跳过时保留到下一次，不按天重复
- 卡片区分“接口不可用”和“未初始化”；接口 404 时不再误报“未初始化”。高级页增加未保存切换提示与未初始化家保存门禁
- 时间窗修改后，未开始的当天计划按新窗口重排；普通聊天/辖区的出门新增 usage tracker 记录实际花费；22:45 辖区增加预算 pre-flight；趋势层增加最低限度低质/NSFW 过滤

### 出门提示词包

- 新增 4 个可编辑场景（深入、探索·给定、探索·随机、22:45 辖区）和 1 条记录写作提示；覆盖存 `prompts/outing/<id>.md`
- 固定工具契约与记录契约始终追加，编辑不能删除 `ta_outing_start/search/read/finish`、`ta_recent/visit/read_session` 或「看到/我的判断」结构
- 支持 revision 冲突、历史版本（最近 20）、恢复默认、预览拼装结果；高级页新增「出门提示词」卡片
- API：`GET /api/dsh-ta/prompts/outing`、`GET/PUT/DELETE /prompts/outing/:id`、`GET /prompts/outing/:id/history`
- 配置通过现有 `configForms` 保存，不新增插件自有配置写接口；`Config` 增加 `outing*` 字段

### 兼容与清理

- 旧 `state/outing.json`（`destination`、裸 uuid）读取兼容；跨天重置 count/active 不变
- 4 次/天、20 分钟陈旧、6000 字上限、followup 进 inbox、02:00 只删已回顾的旧记录、23:00 最多等 active 10 分钟，全部保留
- 生活活动会话清理继续覆盖心跳、辖区与自由出门；完成后删除，未完成保留

### 文档与许可

- `docs/ATTRIBUTION.md`：jieba MIT、THUOCL 免费可商用与引用格式
- README / USAGE 增加出门模式、API、预算、种子来源与数据文件说明
- 发布检查加入 `src/host/outing/**` 与 `docs/ATTRIBUTION.md`

### 任务与素材系统

- 新增 5 个任务的统一注册：日常会话、回顾整理记忆、日记书写、工作区调研、外出；回顾内部按情绪/最近/自我/认识分阶段，判断与写作属于同一任务的两个阶段
- 新增 `GET /api/dsh-ta/tasks`、`GET /tasks/:id`、`POST /tasks/:id/preview`；任务详情只返回摘要，预览按需读取完整拼装
- 新增任务/阶段素材方案：时间范围、素材类型、是否包含已消费素材、字数上限；出门任务支持历史条数
- 素材方案存 `state/task-profiles.json`，支持 revision 冲突、恢复默认；回顾/日记/情绪/出门运行时按方案筛选素材
- 高级页最终收敛为 5 张任务卡：块勾选/排序 + 完整当前提示词；可编辑提示词在块下就地展开保存，生成记忆与契约只读
- 任务配方存 `state/task-compositions.json`；旧提示词原文、样例/当前切换与默认模板对比不再出现在设置页
- 素材选择只保留类型勾选；时间/字数/已消费使用默认。删除 SOUL 旧家迁移提示，新家模板仍自带表达章节

### 测试

- 新增出门域、计划、预算、runner、API、种子层、提示词包、任务系统与客户端静态测试；全量 370 项通过，`npm run check` 通过

### 审核修复（第一批）

- 回顾 `target.recent/self/user` 的可编辑写作上下文真正进入写作请求；动态材料与规则上下文分开拼装
- 02:00 清理改为按 `state/material-consumption.json` 的消费证据删除；未被回顾消费（含被素材预算裁掉）的原文保留
- `ta_outing_finish` 与预算中止增加 session 归属检查，迟到会话不能结算别的 trip
- 计划增加 `inputVersion/runningInputVersion`：旧运行不会清掉运行期间新设置的关键词或隐藏候选；随机候选生成只覆盖发起时的版本
- 回顾/出门提示词卡片的未保存状态上报高级页切换与离开确认；同一天同关键词的 inbox 使用记录文件名，避免互相覆盖
- 时区测试改为跟随 config；`TZ=America/Los_Angeles` 与 `TZ=Asia/Shanghai` 均 370 项通过

## 0.6.0 — 2026-12-05（未发布）

### 提示词架构

- 新增 **回顾提示词包**：高级页可编辑 12 个条目（4 个系统提示 + 8 个目标规则），默认折叠、一次只展开一个；保存、恢复默认、历史版本（每项最近 20 个）、预览拼装结果、字数与修改状态、冲突提示
- 系统提示拆成“可编辑自然语言 + 只读输出契约”；编辑不能移除 JSON / 正文输出契约。目标规则只覆盖 criteria / context，文件标题、占位符、长度上限仍由程序固定
- 覆盖文件存 `$TA_HOME/prompts/review/<id>.md`；不存在即用代码默认值；恢复默认删除覆盖文件并归档历史。默认生效文本与 0.5 逐字一致
- 设置 API：`GET/PUT/DELETE /api/dsh-ta/prompts/review/:id`、`GET /api/dsh-ta/prompts/review`、`GET /api/dsh-ta/prompts/review/:id/history`；400/404/409 与未初始化家限制
- 每次回顾读取当前提示词包，`runs.jsonl` 记录 `promptRevision` 与 `promptOverrides`；状态页显示最近一次回顾的提示词版本与失败阶段。自定义导致输出不合格时按现有重试后失败，不静默回退

### SOUL 合并表达

- 新家默认 SOUL 增加「在即时消息里」与「表情」章节；IM 风格与表情偏好不再单独注入
- 既有 SOUL 不被自动改写；人设页检测缺少章节时提供预览，用户点「补充到草稿」并保存后生效
- `ta_sticker` 工具描述承接限一张、不替代实质回答、结果 Markdown 必须出现在最终回复、不能只发表情等机械规则

### 程序化清理

- 能力清单改为从当前会话工具注册表生成；能力段只保留边界、禁止项和“调用 ta_capabilities 确认”，不再手写重复清单
- 新增场景构建器 `src/host/scenes.js`：心跳、辖区查看、主动消息、回顾触发统一输出动作契约；语气由 SOUL 提供，触发与会话清理行为不变
- 删除 `IM_GUIDANCE`、`stickerGuidance`、`CAPABILITY_GUIDANCE`、`JURISDICTION_PROMPT` 等重复静态提示词

### 生活活动会话清理

- 心跳与 22:45 辖区查看创建的 `ta` 会话，在 `turn/end completed` 且静默窗口结束后自动删除，并移除 `state/internal-sessions.json` 标记
- 未完成、失败或被新 turn 接管的会话保留现场；普通 Ta 会话和 `other` 用途的内部记录不删除
- 插件启动时清理上一次进程遗留的心跳/辖区会话（空闲 live 会话会安全 detach）；正在运行的会话跳过

### 测试

- 当前 295 项通过；新增回顾提示词存储/API/引擎、SOUL 表达章节迁移、能力注册表、场景构建器、生活会话清理与客户端静态检查
- `npm run check` 通过

## 0.5.0 — 2026-12-05

### 配置默认值

- `taHome`、`remeEndpoint` 默认空，不再指向 `~/TATA/home` / 本机 ReMe
- 示例统一 `~/TA`；初始化页不再预填个人路径
- `jurisdictions` 默认空、允许为空；`~/dsh` 只作为 placeholder 示例
- `timezone` 默认跟随系统，可填 IANA 时区覆盖；影响每日回顾时间与日期边界
- ReMe 留空时：`ta_search` 返回“未配置长期记忆”，capture 跳过，状态显示未配置；不发起健康检查

### IM 检测

- 配置保留，不删除、不迁移
- `readImState` 增加 `configured` / `pluginActive` / `state`：未配置、插件未启用、无账号、不兼容、已连接
- 用 `config.resolveConfigByPackage('@michengai/dsh-im-connect')` 确认插件实际启用；家不存在时账号一律不兼容
- 客户端不再把“检测到配置”显示成“已连接”

### 去找Ta

- 使用 `/status` 返回的绝对 home 再注册 Workspace；未展开的 `~` 路径给出明确错误，不再直接调用 `workspace.create`

### 回顾与 SOUL 建议

- UI 将“维护”统一改称“回顾”；设置从配置页移到高级页
- 状态页与「立即回顾」合并成一张「回顾」卡；配置页移除底部服务就绪条；高级页只保留回顾设置
- SOUL 建议从人设页移到状态页，只读展示、可清空；不提供接受/拒绝或任何写 SOUL 的操作；状态页不再显示建议数量
- 回顾任务标题改为 `TA 回顾`，旧的 `TA 维护` 任务会在 ensure 时清理
- 文案清理：四件套、self/RECENT/认识、辖区、心跳等内部说法改为用户可见说法；IM 引导改为安装 `@michengai/dsh-im-connect`

### 按目标回顾

- 手动回顾新增 `targets`：`emotion` / `diary` / `recent` / `self` / `user`；可多选，不传仍为完整日常回顾
- 子集运行只写选中目标，不更新 `lastSuccessDate`、尝试次数或周更 anchor，不推进会话游标；`runs.jsonl` 与 `lastRun` 记录 `kind: manual-targets` 和 `targets`
- 状态页「立即回顾」加入「自定义范围」渐进式折叠，按目标展示并提示子集不会算作完整回顾；回顾设置仍在高级页

### SOUL 编辑器

- 人设页 SOUL 编辑区默认折叠，显示字数/保存状态；有内容时不再把页面撑长
- SOUL 为空时自动展开，方便第一次填写；折叠不丢草稿，保存后保持展开

### 测试

- 当前 266 项通过；新增默认值、IM 状态机、空 home/ReMe、清空建议、找 Ta 路径等回归测试
- `npm run check` 通过

## 0.4.2 — 2026-12-04

- 修复「去找Ta」在配置保存为 `~/...` 时直接拿未展开路径注册 Workspace，导致 `workspace/invalid-path` 的问题；现在使用 `/status` 返回的绝对 home，并对未展开路径给出明确错误
- 补充回归测试；当前 260 项通过

## 0.4.1 — 2026-12-04

- 修复全新安装（TA 家尚不存在）时仍可能创建官方 `TA 维护` 任务的问题：没有家就不建任务，等设置页初始化家后再创建
- 补充缺失家目录的回归测试；发布清单/文档同步 0.4.1

## 0.4.0 — 2026-12-04

### 四件套

- 常驻注入改为 `SOUL.md`（2,500）→ `self/ME.md`（2,500）→ `RECENT-MEMORY.md`（1,200）→ `认识/USER.md`（1,200）→ 称呼（`addressAs`）；空文件不输出标题，超限截断并标「已截断」
- 读取统一经 `withinHome` realpath，symlink 越界不读
- 新家不再创建根 `USER.md`，改为创建空模板 `认识/USER.md`；`RECENT-MEMORY.md` 与 `self/ME.md` 不随初始化创建
- 每日维护写日记与 `RECENT-MEMORY.md`；每周日维护追加两段式整理 `self/ME.md` 与 `认识/USER.md`；四件套都参与注入

### 直调维护引擎与状态机

- 插件内 `setInterval(60s)` 到点直调 `ctx.llm`，一次性调用不产生 Session、不 capture、不进搜索
- 默认每天 `maintenanceTime=23:00` 一次，`maintenanceEnabled` 默认 true；单日最多 2 次尝试，失败后 `maintenanceRetryMinutes=30` 重试，第二次失败当天停止；`lastSuccessDate` 只在所有必跑阶段 ok/skipped 时写
- 阶段 `collect → emotion（当天有 appraisal 才跑）→ diary（有聊天/出门/笔记素材才跑）→ recent → finalize`；每阶段独立 try/catch，失败保留旧文件，`runs.jsonl` 每阶段一行并保留最近 400 行
- 两段式：判断输出 JSON（`NO_UPDATE`/`DECAY_UPDATE`/`UPDATE`），写作输出完整 Markdown；校验长度、标题和 AI 自述，失败重试 1 次后保留旧文件
- `state/maintenance.lock` 用 `openSync('wx')` 原子创建，pid 不存在或超过 2 小时视为陈旧；只释放自己的 runId；转生/删旧家前 abort 并等待维护 idle
- LLM 契约按 P0 实测：每次尝试重新 `prepareCall`，`finish.kind` 为 stop 才算成功，`max-tokens`/`aborted`/`error` 都失败；启动期 `NO_ADAPTER`/`MISSING_CREDENTIAL` 短退避重试；显式传 `reasoningEffort`（默认 `low`）
- 22:45 辖区出门未结束时最多等 10 分钟，仍在进行则记 `outing-active` 继续，日记提示出门记录可能不完整

### 素材消费与增量会话

- 聊天按 `sessionQuery.filterSessions([{kind:'cwd', values:[TA_HOME]}])` 列举，再用 header 筛 `origin === undefined` / `agentPreset === 'ta'` / internal / IM；`state/session-cursors.json` 增量读取，`listEvents`/`readEvent` 优先、`readSession` 兜底
- 按「会话 × 本地日」切片，单片 ≤4,000 字、总素材 ≤12,000 字，超出按时间倒序截断并标记
- 素材有稳定 id（聊天、出门、日记、笔记、ReMe、纠正、情绪）；消费账本 `state/material-consumption.json` 粒度改为 `(materialId, targetFile)`，只有成功写出的 artifact 才记账；已消费素材仍进候选但标为背景

### 情绪 v2 与 appraisal

- `ta_feel` 写 `state/appraisals.jsonl` 和 `state/mood.json`（label/valence/energy/attention），带每 turn、每 session、全局限频
- 维护 emotion 阶段只在当天有 appraisal 时运行；无 appraisal 记 `skipped`，不调用模型
- mood 按 valence/energy/attention 衰减并保留标签（v2）

### 工具变更

- 新增 `ta_feel`、`ta_correction_record`、`ta_soul_propose`、`ta_wiki_list`、`ta_wiki_read`
- 移除 `ta_diary_write`、`ta_self_write`、`ta_impression_write`、`ta_mood_set`
- `ta_wiki_write` 拒绝 `认识/USER.md`；`ta_outing_finish` frontmatter 增加 `id`/`session_id`
- 纠正写 `state/pending-corrections.json`，下一次对话注入；SOUL 建议写 `state/soul-proposals.jsonl`（带 `baseRevision`），只有设置页接受才写 SOUL

### 设置 API 与页面

- `PUT /persona` 只接受 `{field:'soul', content, revision}`；不再由设置页写根 `USER.md`
- 新路由：`GET/PUT /settings/address`、`GET /soul-proposals`、`POST /soul-proposals/:id/accept|reject`、`POST /maintenance/run`（异步 202）、`GET /runs/latest`；参数路由用正则匹配
- `GET /status` 提供 `core`/`maintenance`/`soulProposals`/`im`/`reme`/`generated`；设置页显示四件套字数与上限、维护状态与建议数
- 设置项新增 `maintenanceEnabled`/`maintenanceTime`/`maintenanceReasoningEffort`/`maintenanceMaxAttempts`/`maintenanceRetryMinutes`/`addressAs`/`imOwnerOnly`；`presets` 默认只 `['ta']`

### IM 降级

- `imOwnerOnly=false` 或多私聊绑定 → `reduced`，只注入 SOUL；`owner` 才注入四件套 + 称呼
- 维护收集在 `reduced` 时跳过 IM 会话；设置页展示绑定数与降级 warning
- 能力段改成事实描述：只读权限不是目录隔离，不声称只能读 `$TA_HOME`

### usage callId

- 维护调用写 `category:"maintenance"`、`sessionId:"maintenance"`、`turn:<runId>`、唯一 `callId:<runId>:<stage>:<attempt>`
- 聚合去重键包含 `callId`，同一 run 的多次模型调用不会被误合并
- 运行账本 `runs.jsonl` 记录阶段级 `sourceIds`、`status` 与 `uncachedInput/cacheRead/cacheWrite/output/costCny` usage

### 薄触发会话维护（restructure/0.4 后续）

- 维护调度改回官方 DSH Schedule：任务 `TA 维护` 每天按 `maintenanceTime` 投递，目标 `new`，每次新建 `ta-maintenance` 预设的空会话
- 新增 `ta_maintenance_run` 工具：只允许维护会话调用，内部跑现有确定性引擎；成功后写 `state/maintenance-completions.jsonl`
- 双重结束判断：完成记录 `success=true` + durable `turn/end` 的 `reason.kind=completed` + 2 秒静默；全部满足才删除，失败保留现场
- 删除范围：live session、日志目录、投影缓存、rewind 快照、工作区成员、归档/置顶引用；空项目目录剪掉；内部 detach 不可用时归档 + 冷清理队列
- HMR/双实例会并发创建任务：ensure 会在短延迟后收敛为一个 `TA 维护` 任务
- 插件内定时器只作为 schedule 服务不可用时的兜底

### 结构重整（restructure/0.4）

- 删除全部兼容层、旧家迁移、旧回顾 `ta-review` 预设与日程清理、旧 mood schema 兼容、旧设置 API（`writePersona`/`personaPreview`、旧 `{soul,user}` 请求）以及旧版 0.4.1 周更预留代码（`weeklyUpdateEnabled` 等）；后来按需求恢复了「固定 weeklyDay + 强制立即整理」的最简周更，不再保留旧配置形态；无 `.ta-home` 标记的目录不再被识别为“老家”
- host 迁到 `src/host/`：`storage/`（fs、paths、revision、session-state、time）、`state/`（appraisals、feel、mood、notes、outing、values）、`tools/`（read、write、wiki、shared）、`maintenance/`（collect、consumption、cursors、engine、llm、lock、prompts、runs、sleep、stages、state）、`settings/`（http、routes、persona、status、im、lifecycle、home、defaults、errors）、`usage/`、`im/`、`stickers/`、`memory/`；`runtime.js`、`runtime-manager.js`、`identity.js`、`config.js`、`constants.js`、`records.js` 等仍在 `src/host/` 根
- 根 `index.js` 改为薄壳 `export * from './src/host/index.js'`
- client 迁到单文件 `src/client/client.js`，内部按常量/样式/API/hooks/组件/四个页签/插件入口分区；DSH 客户端插件只接受 `exports["./client"]` 单文件，文件内不得 import 其他模块
- `package.json` 的 `exports["./client"]` 指向 `src/client/client.js`，`files` 改为包含 `src`、不再包含根 `client.js`
- 恢复最小周更：固定 `weeklyDay`（默认周日）自动整理 self/认识，状态页提供「立即整理人物与自我」强制跑一次；`self/history/` 保留最近 30 份
- 测试从 277 项精简后再补回周更/薄触发/清理用例，当前 266 项；`npm run check` 通过
- 0.4.0、0.4.1、0.4.2 均已发布到 npm

### 测试与发布

- `npm test` 266 项通过（2026-12-04 本机实测）；`npm run check` 通过
- `package.json` 版本 0.5.0；发布清单包含 `index.js`、`src/host/`、`src/client/client.js`、`cordis.patch.yml`、`locale`、`docs`
- 测试覆盖状态机/锁、素材收集、LLM 契约与引擎编排；另补四件套 identity、工具、设置路由、IM 降级与客户端静态约束

### 0.5.1 计划（未实现）
- SOUL 建议 diff 预览与对话内 action card
- 真机维护与发布验收
- self/认识周更以固定周日的简化形态保留；后续如扩展节奏，会在 `src/host/maintenance/stages.js` 上迭代

## 0.3.0 — 2026-12-04

- 设置页 Host API：统一前缀 `/api/dsh-ta`，提供 `GET /status`、`GET|PUT /persona`、`POST /home/init`、`POST /lifecycle/reincarnate`、`GET /integrations`；全部要求认证，只接受 JSON，body 上限 64 KiB，统一 `{ ok, data }` / `{ ok: false, error }`，覆盖 400/404/405/409/413/415/500，不向前端返回内部堆栈
- 四标签设置面板：配置 / 人设 / 状态 / 高级；配置页本地档案折叠卡置顶，ReMe 长期记忆与 IM 检测并列，服务就绪条置底；状态页以只读统计为主，花销卡置顶且可二次确认清零
- 家的初始化：空目录生成标准目录、默认 `SOUL.md` / `USER.md` 和 `.ta-home` 标记；已有目录只补缺失项，绝不覆盖已有文件；老用户缺标记时自动补写；默认 `~/TATA/home`，首次创建可改一次，创建后路径锁定；初始化只取决于家，人设和外部连接都可以稍后补
- 人设编辑器：SOUL / USER 两个独立编辑器，各自 revision 与保存按钮；`PUT /persona` 支持 `{field, content, revision}` 单字段保存，保存一个不影响另一个；并发保存返回 409 `PERSONA_CONFLICT` 并保留草稿；保存前预览实际注入内容；超预算（SOUL 2000 / USER 4000 字）只提示不截断，硬上限 5000 字；原子写入
- 连接检测：ReMe `POST /health_check` 最多等 1.5 秒，返回已连接 / 未连接 / 异常；IM Connect 只读 `channels.json` / `sessions.json`，按 cwd realpath、`agentPreset`、私聊、群聊关闭判断兼容性，只展示安全字段，不写 IM 配置
- 路径锁定：普通设置不再显示、也不再提交 `taHome`；家路径只由初始化、转生写入 profile 配置
- 转生：保留 ReMe 记忆，换一个全新空家；不复制旧文件；旧 DSH 会话、旧 IM 记录不动；切换 `taHome` 后运行期 rebind；默认保留旧家，勾选「同时删除旧家」并输入“删除旧家”后才删除本地档案；确认文字“转生”
- 长期记忆（ReMe）：设置页只连接和检测，不删除 ReMe 数据；需要重置时由用户在自己的 ReMe 部署中停止服务、备份或删除 workspace 后重启。远程部署同样适用
- 路径安全：删除旧家要求有效 `.ta-home` 标记，拒绝根目录、`/home`、用户主目录、当前工作目录、DSH profile / 安装目录、已注册工作区及其祖先；转生新家不能等于旧家、位于旧家内部或成为旧家上级
- 运行期 rebind：新增 `RuntimeManager`，统一管理 Capture、Outbox 和定时器；换家时先 stop、再切换配置、再 start，旧的 capture/outbox 不再写旧家；定时器清理函数可重复调用
- 回顾任务迁移：`settings/schedule.js` 按标题与目标 cwd（realpath）识别旧家的回顾任务并删除，缺少 cwd 时只在全库唯一同名任务下保守匹配，绝不删除用户自建任务；转生后为新家确保存在一个每日回顾任务
- 测试：`npm test` 共 161 个用例全部通过（2026-12-04 本机）；新增家初始化、人设、状态、IM、设置路由、生命周期、回顾任务、runtime-manager、设置集成与 client 静态测试
- 术语与 UX：设置页明确区分「本地档案（家）」和「长期记忆（ReMe）」；不再提供“销户”，删除旧家合并在转生里作为可选动作；ReMe 区标注长期记忆及自行重置说明；配置顺序按“外部服务 → 家 → 人设”组织
- 安全与一致性加固：转生期间拒绝其他写接口（409 `LIFECYCLE_BUSY`）；删除旧家前取消并等待旧家运行中的会话；接管非空非 TA 目录需要显式确认；损坏的 `.ta-home` 标记安全改名后重建；人设写入要求家已存在
- 首次点击侧栏“去找Ta”时如果 TA 家还不是 DSH 工作区，自动注册后打开；家未初始化时提示先完成初始化
- 修复：TA 家本身被注册为 DSH 工作区后，删除旧家曾被误判为“受保护目录”；现在允许删除有有效 `.ta-home` 标记的旧家，仍拒绝删除包含其他工作区根的目录
- 本机 DSH 安装实测和远程 Web 验收仍待发布前确认

## 0.2.0 — 2026-12-03

- Host 拆分：config、storage、identity、gates、jurisdiction、tools、life、runtime、reme、prompts、im
- `ta_say` 绑定读取与发送拆到 `im/bindings.js` + `im/say.js`
- 最小表情：`ta_sticker`、本地 Pack loader、图片路由、Web 正文内联图片与 tool receipt、飞书 deliverables
- 表情 Pack 路径校验与图片流错误处理
- DSH agent 花销账本：逐轮 usage、价格表、聚合、CSV/JSON、状态页花销卡片；新增二次确认的本地清零（`POST /usage/reset`，只删日期 JSONL）
- 无价格记录只显示 token，不再伪显 `¥0`
- 文档：`docs/PACKS.md`、`docs/USAGE.md`
- 表情频率配置：`stickerMinGapMinutes`（默认 30）、`stickerMaxPerDay`（默认 12），按会话计算
- 飞书表情改为标准 `deliverables/presented` 交付，Web 侧保留文件卡片

## 0.1.0 — 2026-12-03

首个可发布版本。

- Ta 会话识别：origin、cwd、preset 三重门控
- 从 `$TA_HOME` 注入 SOUL、USER、MEMORY、self
- 只读工具面：`ta_search`、`ta_memory_find`、`ta_memory_read`、`ta_diary_read`
- 受控写入：日记、自述、认识页、长期印象、笔记、心情
- capture / outbox / ReMe 写入与失败重试
- 辖区只读：`ta_visit`、`ta_recent`、`ta_read_session`
- 22:45 人格化辖区外出，23:00 夜间回顾
- 02:00 outing 清理
- 飞书主动消息 `ta_say`
- 设置 → TA 的家面板
- Web 侧边栏「去找Ta」入口
- MIT License
