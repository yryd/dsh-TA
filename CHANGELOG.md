# Changelog

## 0.4.0 — 2026-12-04

### 四件套与迁移

- 常驻注入改为 `SOUL.md`（2,500）→ `self/ME.md`（2,500）→ `RECENT-MEMORY.md`（1,200）→ `认识/USER.md`（1,200）→ 称呼（`addressAs`）；空文件不输出标题，超限截断并标「已截断」
- 读取统一经 `withinHome` realpath，symlink 越界不读；旧 `self/我.md` 双读兜底，`self/history/` 保留最近 30 份
- 新家不再创建根 `USER.md`，改为创建空模板 `认识/USER.md`；`RECENT-MEMORY.md` 与 `self/ME.md` 不随初始化创建，由维护任务按需生成
- 旧家迁移写 `state/migration.json`：旧 `MEMORY.md` 全文复制到 `认识/USER.md`、旧 `self/我.md` 全文复制到 `self/ME.md`；目标已有内容时不覆盖，写 `legacy/` 副本并记 warning；旧文件一个都不删
- 旧根 `USER.md` 保留：设置页确认前只读注入并标「旧用户设定（待确认迁移）」；确认（并入认识 / 设为称呼 / 写入 SOUL 规则）后停止注入
- 旧家未确认迁移前每日维护自动暂停；升级时先删除旧回顾日程任务，`ta-review` 预设保留兼容但不再调度

### 直调维护引擎与状态机

- 删除「创建回顾会话」路径：不再依赖 DSH schedule 与 `ta-review` 预设；插件内 `setInterval(60s)` 到点直调 `ctx.llm`，一次性调用不产生 Session、不 capture、不进搜索
- 默认每天 `maintenanceTime=23:00` 一次，`maintenanceEnabled` 默认 true；单日最多 2 次尝试，失败后 `maintenanceRetryMinutes=30` 重试，第二次失败当天停止；`lastSuccessDate` 只在所有必跑阶段 ok/skipped 时写
- 阶段 `collect → emotion（当天有 appraisal 才跑）→ diary（有聊天/出门/笔记素材才跑）→ recent →（周更 self/认识）→ finalize`；每阶段独立 try/catch，失败保留旧文件，`runs.jsonl` 每阶段一行并保留最近 400 行
- 两段式：判断输出 JSON（`NO_UPDATE`/`DECAY_UPDATE`/`UPDATE`），写作输出完整 Markdown；校验长度、标题和「作为 AI」，失败重试 1 次后保留旧文件
- `state/maintenance.lock` 用 `openSync('wx')` 原子创建，pid 不存在或超过 2 小时视为陈旧；只释放自己的 runId；转生/删旧家前 abort 并等待维护 idle
- LLM 契约按 P0 实测：每次尝试重新 `prepareCall`，`finish.kind` 为 stop 才算成功，`max-tokens`/`aborted`/`error` 都失败；启动期 `NO_ADAPTER`/`MISSING_CREDENTIAL` 短退避重试；显式传 `reasoningEffort`（默认 `low`）
- 22:45 辖区出门未结束时最多等 10 分钟，仍在进行则记 `outing-active` 继续，日记提示出门记录可能不完整

### 素材消费与增量会话

- 聊天按 `sessionQuery.filterSessions([{kind:'cwd', values:[TA_HOME]}])` 列举，再用 header 筛 `origin === undefined` / `agentPreset === 'ta'` / internal / IM；`state/session-cursors.json` 增量读取，`listEvents`/`readEvent` 优先、`readSession` 兜底
- 按「会话 × 本地日」切片，单片 ≤4,000 字、总素材 ≤12,000 字，超出按时间倒序截断并标记
- 素材有稳定 id（聊天、出门、日记、笔记、ReMe、纠正、情绪）；消费账本 `state/material-consumption.json` 粒度改为 `(materialId, targetFile)`，只有成功写出的 artifact 才记账；已消费素材仍进候选但标为背景
- 周更用 `runs.jsonl` 的 `sourceIds` 按来源归并，同一来源只算一次

### 情绪 v2 与 appraisal

- `ta_feel` 写 `state/appraisals.jsonl` 和 `state/mood.json`（label/valence/energy/attention），带每 turn、每 session、全局限频
- 维护 emotion 阶段只在当天有 appraisal 时运行；无 appraisal 记 `skipped`，不调用模型
- 旧 mood 字段兼容读取，mood 衰减与标签保留按修复方案实现

### 工具变更

- 新增 `ta_feel`、`ta_correction_record`、`ta_soul_propose`、`ta_wiki_list`、`ta_wiki_read`
- 移除 `ta_diary_write`、`ta_self_write`、`ta_impression_write`、`ta_mood_set`（`ta_recent_write` 本来不存在）
- `ta_wiki_write` 拒绝 `认识/USER.md`；`ta_outing_finish` frontmatter 增加 `id`/`session_id`
- 纠正写 `state/pending-corrections.json`，下一次对话注入；SOUL 建议写 `state/soul-proposals.jsonl`（带 `baseRevision`），只有设置页接受才写 SOUL

### 设置 API 与页面

- `PUT /persona` 只接受 `{field:'soul', content, revision}`，旧 `{soul,user}` 返回 400；不再由设置页写根 `USER.md`
- 新路由：`GET/PUT /settings/address`、`GET /soul-proposals`、`POST /soul-proposals/:id/accept|reject`、`GET/POST /migration/user`、`POST /maintenance/run`（异步 202）、`GET /runs/latest`；参数路由用正则匹配
- `GET /status` 扩展为 `core`/`maintenance`/`migration`/`soulProposals`/`im`（含 dmBindings 与 mode）；设置页显示四件套字数与上限、维护状态、迁移提示和建议数
- 设置项新增 `maintenanceEnabled`/`maintenanceTime`/`weeklyDay`/`weeklyUpdateEnabled`/`maintenanceReasoningEffort`/`maintenanceMaxAttempts`/`maintenanceRetryMinutes`/`addressAs`/`imOwnerOnly`；`presets` 默认只 `['ta']`，`reviewScheduleEnabled` 默认 false 且只用于清理旧任务

### IM 降级

- `imOwnerOnly=false` 或多私聊绑定 → `reduced`，只注入 SOUL；`owner` 才注入四件套 + 称呼
- 维护收集在 `reduced` 时跳过 IM 会话；设置页展示绑定数与降级 warning
- 能力段改成事实描述：只读权限不是目录隔离，不声称只能读 `$TA_HOME`

### usage callId

- 维护调用写 `category:"maintenance"`、`sessionId:"maintenance"`、`turn:<runId>`、唯一 `callId:<runId>:<stage>:<attempt>`
- 聚合去重键包含 `callId`，同一 run 的多次模型调用不会被误合并
- 运行账本 `runs.jsonl` 记录阶段级 `sourceIds`、`status` 与 `uncachedInput/cacheRead/cacheWrite/output/costCny` usage

### 测试与发布

- `npm test` 277 项通过（2026-12-04 本机实测）；`npm run check` 通过
- `package.json` 版本 0.4.0；发布清单加入 `maintenance/`、`records.js`、`settings/migration.js`，发布检查覆盖这些文件
- 维护相关测试覆盖状态机/锁、素材收集、LLM 契约与引擎编排；另补四件套 identity、迁移、工具、设置路由与 IM 降级

### 0.4.1 计划（未实现）

- 打开 self/认识周更（`weeklyUpdateEnabled`）
- 纠正自动整合：周更写入后把被引用的纠正标 `integrated`
- SOUL 建议队列 UI 完善（列表、接受/拒绝交互）
- 真机维护与发布验收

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
