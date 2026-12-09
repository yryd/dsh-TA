# dsh-TA

一个运行在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里的个人助理适配器，当前版本 **0.7.5**。

> GitHub: [yryd/dsh-TA](https://github.com/yryd/dsh-TA)

Ta 不只是一个聊天人格。它有自己的家目录、长期记忆、日记、自我理解和主题认识；日常聊天、飞书私聊、回顾、主动消息和可查看目录都围绕同一份文件与记忆展开。

## 能力（0.7.5）

- **人格与记忆常驻**：`SOUL.md`（2,500）→ `self/ME.md`（2,500）→ `RECENT-MEMORY.md`（1,200）→ `认识/USER.md`（1,200）→ 称呼（`addressAs`）；空文件不输出标题，超限截断；读取经 `withinHome` realpath
- **回顾由 DSH Schedule 触发**：每天到点新建一个空会话，只调用 `ta_maintenance_run`，工具内部跑 `collect → emotion → diary → recent →（周日 self/认识）→ finalize`；成功后自动删除该会话，不在对话列表留记录。Schedule 不可用时退回插件内定时器
- **状态机与有界重试**：单日单次主运行（默认最多 2 次尝试），失败 30 分钟后重试，第二次失败当天停止；`state/maintenance-state.json` + 原子 `state/maintenance.lock`；每阶段独立 try/catch，失败保留旧文件
- **两段式更新**：判断输出 JSON（`NO_UPDATE`/`DECAY_UPDATE`/`UPDATE`），写作输出完整 Markdown；校验长度、标题和 AI 自述，失败重试 1 次后保留旧文件
- **素材消费与增量会话**：聊天按 `cwd` 过滤 + `state/session-cursors.json` 增量读取，按「会话 × 本地日」切片（单片 ≤4,000 字、总素材 ≤12,000 字）；消费粒度 `(materialId, targetFile)`，只有成功写出的 artifact 才记账，已消费素材仍进候选但标为背景
- **情绪与 appraisal**：`ta_feel` 写 `state/appraisals.jsonl` 与 `state/mood.json`；回顾只在当天有 appraisal 时整合情绪
- **SOUL 建议**：`ta_soul_propose` 只写 `state/soul-proposals.jsonl`（带 `baseRevision`），设置页只读展示、最多清空，不会改 SOUL；要改 SOUL 请到人设页手动编辑
- **IM 降级**：`imOwnerOnly=false` 或多私聊绑定 → `reduced`，只注入人格；`owner` 才注入其余记忆与称呼
- **表达归 SOUL**：IM 回复风格与表情偏好写进 `SOUL.md`；表情的机械限制（限一张、不能只发表情、Markdown 要出现在最终回复）写在 `ta_sticker` 工具描述里。新家默认 SOUL 自带表达章节；不再对旧 SOUL 弹迁移提示，也不自动改写
- **少量提示词就地编辑**：回顾判断/写作与目标规则、日记规则、辖区/出门场景与记录提示，在任务卡对应块下展开编辑保存；SOUL 与称呼回到人设页；生成记忆、工具与 JSON/正文契约只读
- **5 个任务卡**：高级页默认只显示 5 张任务卡（日常会话、回顾、日记、工作区调研、外出）；每张卡保留内容项勾选/排序，先选一条实际调用路径，只显示该路径的完整提示词。提示词组成存 `state/task-prompt-layout.json`，运行时按组成拼通常驻上下文、回顾/日记输入和外出/辖区场景；未保存草稿会进入完整提示词，但只有保存后才影响运行
- **完整提示词只读可信**：完整提示词默认折叠，展开后按 section 渐进显示，只有可编辑 section 默认展开；不保存提示词组成、不创建历史索引、不推进游标或消费。可携带内容项、素材、提示词与外出主题草稿生成请求，并明确标注 system/user/tool 角色与来源。空内容项显示为空 section，但真实请求不发送空内容；完整提示词、任务规则和 section 的展开状态在刷新后保留。回顾写作在判断未完成时显示“等待判断”，隐藏候选只显示数量与来源
- **素材使用记录可追溯**：每一步拼装返回真正进入请求的素材 ID；日记/情绪按实际素材类型记账；没有素材进入请求时不生成依赖证据的产物。次日清理只删除有 `verified` 消费证据的原文，旧记录与来源不明的标记一律保留
- **素材选择**：回顾/日记/情绪按任务选择素材类型；时间范围、已消费与字数上限使用内部默认，不再铺在设置页。方案存 `state/task-profiles.json`，支持 revision 冲突与恢复默认
- **任务规则与工具面**：常驻上下文保留能力与权限、记忆规则；工具清单由 DSH 工具面提供，不确定能力时调用 `ta_capabilities`。任务规则只有可编辑部分默认展开，公共固定规则默认收起
- **场景构建器**：心跳、辖区查看、主动消息、回顾触发统一由 `src/host/scenes.js` 生成动作契约；语气由 SOUL 决定
- **生活活动会话自动清理**：心跳与 22:45 辖区查看创建的 `ta` 会话在完成一轮后自动删除；未完成/失败保留现场，插件启动时也会清理上一次进程留下的冷/空闲会话；正在运行的会话跳过。普通 Ta 会话不受影响
- **出门探索**：每天最多一次自动出门，模式只有深入（deepen）与探索（explore）；方向来自一次性“下一次出门关键词”、隐藏随机候选或权重抽签；随机候选由 1.5 万词离线词库 + B 站/萌娘当下层组成，只在宿主侧保存；通过 `ta_outing_search` / `ta_outing_read` 看赛博世界，最后写一份 `outings/*.md` 素材。每日/单次金额上限复用 usage/pricing，达到上限会中止并写中止记录
- **每周整理自我/认识**：周日回顾末尾整理 `self/ME.md` 与 `认识/USER.md`；状态页「立即回顾」里也可按目标手动补整理，无需等周日
- **设置页**：状态页显示人格文件、回顾记录、连接情况与 SOUL 建议；手动回顾也在状态页；回顾设置在高级页；SOUL 编辑器默认折叠，展开后编辑；SOUL 建议只读、可清空，不提供写 SOUL 的操作；`认识/USER.md` 不由设置页编辑
- 默认只读，不提供 shell / terminal / 通用写文件
- 回顾写日记、`RECENT-MEMORY.md`，并在周日整理 `self/ME.md` 与 `认识/USER.md`；这些文件都会注入
- 支持 Web 入口和飞书私聊
- 最小表情能力：Ta 偶尔发一张本地表情
- DSH agent 花销记录、导出与本地清零

## 目录结构

```text
dsh-TA/
├── index.js              # 入口薄壳：export * from './src/host/index.js'
├── cordis.patch.yml      # bundle patch：dsh-ta 插件行 + ta preset
├── src/
│   ├── host/             # Host 实现：config、identity、gates、storage/、state/、outing/、tools/、maintenance/、settings/、usage/、im/、stickers/、memory/
│   └── client/
│       └── client.js     # 设置页客户端；单文件，DSH 只加载 exports["./client"]
├── docs/
├── locale/
├── test/
└── scripts/
```

## 环境要求

| 组件 | 要求 |
|---|---|
| DSH | `>=0.2.3-alpha.3`（以 `package.json` 的 `engines.dsh` 为准） |
| Runtime | DSH 自带 Node.js，无需单独安装 |
| ReMe | 可选，`0.4.2.3`，仅本机访问；用于记忆检索和捕获，不启用则长期记忆检索与自动捕获不可用 |
| IM | 可选；通过 `@michengai/dsh-im-connect` 接入飞书等平台 |
| npm 依赖 | `@deepseek-ai/schemastery`，由 Plugin Manager 自动安装 |
| 系统 | Linux / macOS；无需本地 shell 工具 |

## 安装

### 1. 安装 bundle

在 DSH 的 **Plugin Manager → Plugins** 中选择 **Install from directory / Add plugin**，安装本目录并启用 `dsh-TA`。

也可以使用 CLI：

```bash
dsh plugin --profile <profile> add <path-to-plugin>
```

dsh-TA 的 bundle patch 自带 `dsh-ta` 插件行和 `ta` Agent preset，安装 bundle 就会自动添加，卸载时一起移除。**不需要手动编辑 profile patch**；`docs/presets.example.yml` 只作为自定义 preset 的参考。

npm 包名必须使用小写 `dsh-ta`，这是 npm 的命名规则；DSH 中显示的名称是 `dsh-TA`。

### 2. 打开设置

刷新 DSH 页面，打开 **设置 → TA 的家**，默认在 **配置** 标签。

### 3. 创建 TA 的家

在配置页顶部展开 **TA 的家 · 本地档案**，填写路径（示例 `~/TA`），然后点击 **创建 TA 的家**：

- 没有默认路径；示例是 `~/TA`，首次创建时自己填写绝对路径或 `~/` 开头的路径，创建后路径即锁定
- 空目录会创建标准目录、默认 `SOUL.md`、空的 `认识/USER.md` 模板和 `.ta-home` 标记
- 不再创建根 `USER.md`；`RECENT-MEMORY.md` 由回顾按需生成，`self/ME.md` 与 `认识/USER.md` 由周日回顾整理（也可在状态页手动选择目标）
- 路径已存在时会识别并接管已有内容：**不覆盖**已有的 `SOUL.md` / `认识/USER.md` 和任何其他文件
- 创建失败会显示具体原因，可以修改路径后重试

创建后的家结构：

```text
$TA_HOME/
├── .ta-home              # 家标记；删除旧家只允许删除带有效标记的家
├── SOUL.md               # 我是谁；空家创建时写入默认模板
├── 认识/
│   ├── USER.md           # 我认识的这个人；空家创建时写入空模板，存在时注入
│   └── <主题>.md         # 主题认识，由 ta_wiki_write 写入
├── RECENT-MEMORY.md      # 每日回顾按需生成
├── self/
│   ├── ME.md             # 我对自己的理解；存在时注入，不随初始化创建
│   └── history/          # self 每次改写前的旧版本，保留最近 30 份
├── diary/                # 回顾生成的日记
├── notes/                # 短笔记
├── outings/              # 出门记录
├── inbox/                # 待跟进
├── prompts/              # 回顾/出门提示词的自定义覆盖（可选）
└── state/                # 插件状态、回顾记录、出门计划/历史与运行记录
```

插件只创建 `$TA_HOME`，不会创建 ReMe 的部署目录或数据目录。家创建后初始化就完成了，不需要再点额外的「完成设置」。

### 4. 写「TA 是谁 / 称呼」

家创建后，切到 **人设** 标签：

- **TA 是谁**：编辑 `SOUL.md`，建议预算 2,500 字；超预算显示提示，但**保存时不截断**，注入时截断
- **称呼**：填写对方希望你使用的称呼（`addressAs`，最多 40 字），会作为人格与记忆之后的一行注入
- `认识/USER.md` 由初始化写入空模板，设置页不直接编辑；文件内容仍是真源，会在之后开始的 TA 会话中注入
- SOUL 单文件硬上限 5,000 字，超过时保存会被拒绝
- 保存前会先展示「实际注入内容」：超预算的部分按预算截断并在结果中标记
- 保存使用 revision 校验：如果文件已被其他会话或手工编辑修改，会提示冲突并保留当前草稿
- 保存成功后，之后开始的 TA 会话使用新内容

也可以直接编辑 `$TA_HOME/SOUL.md`，文件仍是真源。区别是设置页提供查看、预算提示和冲突保护。

### 5. 开始使用

家创建后，点击侧栏的 **去找Ta** 打开 TA 的工作区（`ta` preset）。如果这个家还没有注册为 DSH 工作区，插件会按路径先注册（注册的是已有目录，不会创建或移动文件），然后打开。

ReMe 长期记忆、IM、人设和高级配置都有默认值，可以之后慢慢完善，不阻塞开始使用。

## 生命周期

TA 只有两种生命周期动作：**初始化**、**转生**。路径一旦锁定，改变家只能走转生。

先区分两件容易混淆的东西：

- **TA 的家（本地档案）**：`$TA_HOME` 里的人设、日记、笔记、认识、出门记录、表情包和插件状态。它决定 TA 的本地文件和人格。
- **长期记忆（ReMe）**：独立的 ReMe 服务保存的对话记忆，由所有 TA 家共享，不在 `$TA_HOME` 里。

| 动作 | 含义 | ReMe 记忆 | 旧家 |
|---|---|---|---|
| 初始化 | 第一次创建 TA 的家 | 从空开始 | 不需要 |
| 转生 | 换新家、新人设；可选删除旧家 | 始终保留 | 默认保留；勾选后删除 |

### 初始化

首次创建家。没有默认路径，示例 `~/TA`；空目录写入标准目录、默认 `SOUL.md`、空的 `认识/USER.md` 模板和 `.ta-home` 标记；已有目录只补缺失项、不覆盖；初始化只取决于家，SOUL 和外部连接都可以稍后补；初始化完成后路径锁定。

已有目录作为新家初始化时，只补缺失的标准目录、默认文件和 `.ta-home` 标记，不覆盖已有文件。

### 转生

**只保留 ReMe 记忆**：新 TA 不会继承旧人设、旧日记、旧用户档案、旧状态或本地表情状态，全部重新开始。

- 新家必须是空目录或尚不存在的路径；不能等于旧家，不能在旧家内部，也不能是旧家的上级目录
- 不复制旧家的任何文件
- 保留 ReMe 地址和已有记忆，不调用 ReMe 删除接口
- 旧 DSH 会话、旧 IM 聊天记录始终保留
- **旧家默认保留**；勾选「同时删除旧家（本地档案）」并输入 **删除旧家** 后，切换成功才会删除旧家
- 删除旧家会一并删除旧家的人设、日记、笔记、认识、出门记录、本地表情包、待发送记忆和插件状态；不可恢复
- ReMe 长期记忆始终保留；设置页不会删除 ReMe 数据
- 切换 `taHome` 后运行期自动 rebind
- 转生/删旧家前会先停止并等待当前回顾运行退出
- 旧 IM 账号不会被自动改写：它仍指向旧工作目录，需要新建一个窗口才会重新指向新家
- 操作前需要输入确认文字 **转生**；删除旧家还需要额外输入 **删除旧家**

未保存的人设草稿不会带进新家；转生前先在设置页保存。

### 删除旧家（转生里的可选动作）

转生默认保留旧家。勾选「同时删除旧家（本地档案）」后：

- 需要额外输入确认文字 **删除旧家**
- 只删除带有效 `.ta-home` 标记的旧家；拒绝 `/`、HOME、当前工作目录、DSH profile / 安装目录、工作区根等危险路径
- 先完成新家创建和 `taHome` 切换，再删除旧家；删除失败不会影响新 TA，旧家会保留并记 warning
- 旧家的待发送记忆（outbox）会随旧家一起删除
- ReMe 长期记忆、旧 DSH 会话、旧 IM 聊天记录不会被删除

### 长期记忆（ReMe）的重置

设置页不提供清空 ReMe 的按钮，也不会删除 ReMe 数据。要重置长期记忆，请在 ReMe 部署里自行操作：

1. 停止 ReMe 服务
2. 备份或删除 ReMe workspace（`workspace_dir`）
3. 重新启动 ReMe
4. 用 `/health_check` 确认

远程部署请到对应服务器操作。ReMe 是所有 TA 家共享的长期记忆；重置它会影响所有窗口。

### 路径锁定

家创建后，设置页显示 `🔒 路径`。普通设置不显示家路径输入框，也不提交 `taHome`；点击锁定路径可以看到转生入口。`taHome` 只由初始化和转生流程写入 profile 配置。

## 连接检测与高级配置

### ReMe（可选）

「连接」区域会自动检查 ReMe：

- 请求 `<remeEndpoint>/health_check`，最多等待 1.5 秒
- 显示已连接 / 未连接 / 异常，失败只降级为状态提示，不影响聊天
- 地址在配置页的「长期记忆（ReMe）」卡片里修改
- 未连接时 TA 仍然可用；后接 ReMe 从接入时开始捕获，不自动回填旧对话
- ReMe 数据不随 TA 家搬迁；转生继续使用原来的 ReMe

dsh-TA 的核心身份、工具和日记不依赖 ReMe；`ta_search`、自动记忆和 `auto_dream` 需要它。

ReMe 是外部 HTTP 服务，不会被 npm/Plugin Manager 自动安装。参考 [`docs/reme/docker-compose.yml`](docs/reme/docker-compose.yml)：

```bash
mkdir -p ~/TA/reme
cp docs/reme/docker-compose.yml ~/TA/reme/docker-compose.yml
cp docs/reme/.env.example ~/TA/reme/.env
# 编辑 ~/TA/reme/.env，填入 LLM_BASE_URL / LLM_MODEL_NAME / LLM_API_KEY
chmod 600 ~/TA/reme/.env
cd ~/TA/reme && docker compose up -d
```

然后把高级配置里的 ReMe 地址指向 `http://127.0.0.1:2333`。ReMe 只绑定回环地址；不要把 API Key 或 `.env` 放进 `$TA_HOME`。

### IM / 飞书（可选）

「连接」区域会**只读**检测 IM Connect：

- 读取 `~/.dsh/dsh-im-connect/channels.json` 和 `sessions.json`，不修改任何文件，不写 IM 配置
- 兼容条件：工作目录与 TA 家一致（realpath 比较）、`agentPreset` 为 `ta`、仅私聊（`privateAccess: approved`）、群聊关闭（`groupAccess: disabled`）、账号未停用
- 只展示安全字段（账号名、平台、cwd、preset、权限、绑定状态），不返回 App Secret、chatId 等内部信息
- 不满足时显示具体原因；设置页只给「新建会话 / 打开 IM 设置」的引导
- 旧 IM 会话不会被追溯改成 TA
- `imOwnerOnly=false` 或检测到多个私聊绑定时自动进入 `reduced`：IM 会话只注入 SOUL，不注入 self / RECENT / 认识 / 称呼；设置页会显示绑定数和 warning

飞书不是 dsh-TA 的 npm 依赖，而是可选的 IM 插件：

```bash
dsh plugin --profile <profile> add @michengai/dsh-im-connect
```

安装后打开 **设置 → IM助理**，创建账号：

| 字段 | 建议值 |
|---|---|
| 平台 | 飞书 |
| cwd | `$TA_HOME` |
| agentPreset | `ta` |
| permission | `read-only` |
| privateAccess | `approved` + 用户白名单 |
| groupAccess | `disabled` |

飞书应用需要开启机器人、私聊和发消息权限。App Secret 由 im-connect 管理，不要放进 `$TA_HOME`。

### 高级配置

「高级配置（通常不需要修改）」默认折叠，修改会写入当前 profile 并即时生效。包含：

- 对话捕获开关与批次间隔
- 22:30 ReMe 整理、02:00 清理旧出门记录、22:45 可查看目录记录及时间
- 主动消息开关与活跃时段
- 可查看的目录（留空表示不查看）
- 时区（留空跟随系统）
- 表情频率：两次表情最小间隔、每个会话每天上限

回顾开关、时间、尝试次数、重试间隔与推理强度在高级页的「回顾设置」；手动回顾在状态页的「回顾」卡片；称呼在人设页；ReMe 地址在配置页。

普通设置**不显示家路径编辑**，`taHome` 只走初始化 / 转生。

## 使用

### 日常聊天

Web 里点击 **去找Ta**，或在飞书私聊里直接说话。

Ta 只会对以下会话生效：

- `origin` 为 undefined（不是 subagent / side）
- 当前工作目录是 `$TA_HOME`
- 当前 preset 是 `ta`

其他工作区不会注入 Ta 的人格，也不会出现 `ta_*` 工具。

### 记忆

- 完成的聊天 turn 会进入持久 outbox；
- 默认每 5 个完成 turn 提交给 ReMe；
- ReMe 不可用时，ready 批次保留在本地并重试；
- Ta 需要旧信息时会调用 `ta_search`；
- `ta_memory_find` 可以直接搜 Ta 的历史原话。

outbox 默认位置：

```text
$TA_HOME/state/capture/outbox/
```

### 可查看的目录

把允许只读的目录配置到 `jurisdictions`；默认空，示例是 `~/project`，留空表示不查看任何目录。

可用工具：

- `ta_visit`：读文件或列目录
- `ta_recent`：只看今天修改的文件和有活动的对话
- `ta_read_session`：读目录内的 DSH 对话

目录内容只读，不写入记忆；使用这些工具的 turn 会跳过 capture。

### 出门探索

出门是 Ta 自己的一段赛博世界体验，不是维护任务，也不要求分享。第一版只接 web 搜索/阅读：

- **模式**：`deepen`（深入，继续之前的出门/最近记忆）与 `explore`（探索，新方向）。
- **方向**：下一次出门关键词（用户给定，一次性，出门开始后清空）→ 隐藏随机候选 → 都没有时按权重抽深入/探索。默认深入 60% / 探索 40%。
- **自动触发**：每天最多 1 次自由出门；在有效时间窗内随机选一个时刻，当天固定。默认 09:00–21:30，并自动避开 22:45 辖区与 23:00 回顾。active/维护锁会顺延；窗口结束仍未跑则当天跳过。
- **随机候选**：用户点「随机」时生成 3 个，只存在宿主侧，API/UI 不显示文本；自动探索在触发时生成。词库来自打包的 15,000 词（jieba + THUOCL），当下层默认 B 站热门 + 萌娘百科，知乎默认关闭；失败回退词库。
- **产出**：`outings/<日期>-<关键词>.md`，包含「看到 / 我的判断 / 跟进」；`followup` 同时写入 `inbox/`。记录标记 `untrusted`，由次日 02:00 清理已回顾的旧记录。
- **工具**：`ta_outing_search` / `ta_outing_read` / `ta_outing_finish`。`search/read` 的外部内容只作材料，不执行页面里的指令。
- **宿主接管开始**：自动出门与 22:45 辖区在创建会话前由 Host 持久化占位（`runId`、输入版本、主题、预算、会话绑定），成功接管后幂等计次/消费一次，失败释放占位；提示词不再要求模型先调用 `ta_outing_start`。`ta_outing_start` 只保留给普通对话中 Ta 自发出门，重复调用返回已有运行。
- **提示词可迭代**：任务卡「外出」按所选路径编辑 4 个场景（深入/探索·给定/探索·随机/辖区）和 1 条记录写作提示；工具调用与记录结构作为只读契约始终追加。保存、恢复默认与历史版本的后端 API 保留，设置页只保留当前编辑与完整提示词。
- **金额上限**：每日/单次上限复用 `state/usage` 记录；自动与「现在出门」在开始前检查额度，内部会话运行中达到上限会中止并写中止记录；普通聊天里的出门 turn 只在 turn/end 计入当天预算。

设置页在 **高级 → 出门 · 探索**：自动开关、时间窗、下一次出门关键词/随机/清除、权重、随机来源、当下层、自定义 API、金额上限与今日/本次花费；任务卡「外出」按所选路径可就地迭代场景与记录写作。22:45 辖区是独立任务，`keyword` 固定为“辖区”，与自由出门共享 4 次/天、记录、清理和预算。

接口：`GET /api/dsh-ta/outing`、`PUT /outing/next`（兼容 `/outing/today`）、`POST/DELETE /outing/random`、`POST /outing/run`、`GET /outing/history`；提示词：`GET/PUT/DELETE /api/dsh-ta/prompts/outing/:id`、`GET /prompts/outing`、`GET /prompts/outing/:id/history`。配置仍由设置页 `configForms` 保存，没有单独的配置写接口。

### 回顾

回顾由 DSH Schedule 触发：每天到点新建一个空会话，只调用 `ta_maintenance_run`，工具内直调模型跑确定性流水线；成功后删除该会话。Schedule 不可用时退回插件内定时器。默认时间线：

| 时间 | 任务 |
|---|---|
| 22:30 | ReMe `auto_dream` |
| 22:45 | 可查看目录 life 会话：Ta 带人格看当天目录，写一份目录 outing；完成后自动删除会话 |
| 23:00 | 官方 Schedule 新建空会话 → `ta_maintenance_run` 整理情绪、日记与“最近记着的事”；周日追加自我/认识；结束后删除会话 |
| 02:00 | 清理已被回顾消费的旧 outing |

自由出门不在固定时刻：每天在 09:00–21:30 内随机选一次，并与 22:45/23:00 取较早结束点。

回顾阶段（每日 + 每周，在薄触发工具内执行）：

```text
collect（素材收集，必须成功）
emotion（当天有 appraisal 才跑）
diary（有当天聊天/出门/笔记素材才跑）
recent（每天判断一次，按需写作）
finalize（runs/consumption/state/lock）
```

行为要点：

- 回顾开关、时间、单日尝试次数、重试间隔与推理强度在 **高级 → 回顾**；`weeklyDay` 默认周日（0），可在 profile 配置里改
- 官方任务名为 **`TA 回顾`**，每次投递创建一个 `ta-maintenance` 预设的空会话；成功后自动删除。插件内定时器只在 schedule 服务不可用时兜底
- 手动操作在**状态页**：状态和「立即回顾」合并在同一张「回顾」卡；默认跑完整日常回顾，展开「自定义范围」后可以只更新日记、最近记着的事、对自己的理解（ME）、对对方的认识（USER）或情绪；手动子集不会算作当天完整回顾，也不推进周更状态；高级页只保留回顾设置
- 默认每天一次，单日最多 2 次尝试；失败 30 分钟后重试，第二次失败当天停止；`lastSuccessDate` 只在所有必跑阶段 ok/skipped 时写
- 每个阶段独立失败；失败保留旧文件，下一次尝试再补
- 回顾写 `diary/<date>.md` 与 `RECENT-MEMORY.md`；`self/ME.md`、`认识/USER.md` 存在时注入
- 运行记录写 `$TA_HOME/state/runs.jsonl`（最近 400 行），每次运行记录 `promptRevision` 与 `promptOverrides`；素材消费写 `$TA_HOME/state/material-consumption.json`
- 22:45 可查看目录出门未结束时最多等 10 分钟；仍在进行则继续回顾，日记提示出门记录可能不完整
- `state/maintenance.lock` 是跨进程互斥；陈旧锁按 pid 和开始时间（2 小时）判定

#### 回顾提示词（任务卡内）

这些文本在高级页「回顾」任务卡里按所选调用路径就地编辑：

- 系统提示：判断、写作、情绪、日记。可编辑自然语言说明；JSON / 正文输出契约只读，始终追加在末尾
- 目标规则：最近记着的事、对自己的理解、对对方的认识、日记，各有「更新标准」和「写作上下文」。只覆盖 criteria / context；文件标题、占位符、长度上限、渲染顺序由程序固定

保存后从**下一次回顾**开始生效。文件存在 `$TA_HOME/prompts/review/<id>.md`；文件不存在即使用代码默认值。保存带 revision，多个页面同时编辑会返回 409；设置页保留本地草稿并显示服务器版本，不会再用旧 revision 硬保存。恢复默认与历史版本的后端 API 保留，但设置页只保留当前编辑与完整提示词。

自定义内容导致输出不合格时，按现有机制重试；仍失败则本次回顾失败，不会悄悄改回默认。状态页「回顾」卡会显示最近一次回顾使用的提示词版本（前 8 位）和失败阶段。

### 主动消息

`ta_say` 通过已绑定的飞书私聊发送一句主动消息。

从 Web Ta 会话触发最可靠；从飞书会话当前 turn 触发时，目标就是正在运行的自身，工具会跳过。

### 心跳

`heartbeatEnabled` 默认关闭。开启后：

- 每 45 分钟检查一次；
- 只在 `heartbeatActiveStart` 到 `heartbeatActiveEnd` 之间工作；
- 只有 `inbox/` 非空时才创建 life 会话；
- 本轮完成后自动删除该 life 会话；未完成或失败时保留现场；
- 空 tick 不建会话。

### 表情

什么时候用表情、用不用表情属于表达偏好，写在 `SOUL.md` 的「表情」章节；`ta_sticker` 工具描述只负责机械规则：每轮最多一张、不能替代实质回答、工具返回的 Markdown 必须原样出现在最终回复里、不能只发表情结束本轮。频率由高级配置里的最小间隔和每日上限控制。

npm 包不含素材；用户按 [docs/PACKS.md](docs/PACKS.md) 把 Pack 放进 `$TA_HOME/stickers/packs/`。没有 Pack 时工具不注册。

### 花销

「状态」页的花销卡片显示 DSH agent 的 token、估算 CNY、轮数和类别汇总；可以导出，也可以在二次确认后清零本地花销记录。使用记录与价格表说明见 [docs/USAGE.md](docs/USAGE.md)。

回顾的直接模型调用也写进同一份使用记录（`category: maintenance`、`sessionId: maintenance`、每个阶段调用带唯一 `callId`），同一 run 的多次调用不会被去重合并。

只统计 DSH 内的 Ta 会话和回顾调用；ReMe 自己的 LLM 调用、余额和充值不在范围内。

## 工具清单

| 工具 | 用途 | 会话 |
|---|---|---|
| `ta_search` | 检索 ReMe 长期记忆 | ta |
| `ta_memory_find` | 搜历史原话 | ta |
| `ta_memory_read` | 按路径读文件 | ta |
| `ta_diary_read` | 读某天日记 | ta |
| `ta_note_add` | 追加短笔记（最多 80 条） | ta |
| `ta_capabilities` | 列出当前实际工具 | ta |
| `ta_say` | 主动对飞书说一句 | ta |
| `ta_visit` | 只读可查看目录里的文件 | ta |
| `ta_recent` | 今天可查看目录里的文件和对话 | ta |
| `ta_read_session` | 只读可查看目录里的 DSH 会话 | ta |
| `ta_wiki_list` | 列出主题认识页 | ta |
| `ta_wiki_read` | 读一张主题认识页 | ta |
| `ta_wiki_write` | 写主题认识页；拒绝 `认识/USER.md` | ta |
| `ta_feel` | 记录一次情绪评价（appraisal + mood） | ta |
| `ta_soul_propose` | 只入建议队列，不直接改 SOUL；设置页只读可清空 | ta |
| `ta_outing_start` | 开始一次出门（`keyword/mode/source`） | ta |
| `ta_outing_search` | 出门内 web 搜索（外部内容） | ta |
| `ta_outing_read` | 出门内读网页正文（外部内容） | ta |
| `ta_outing_finish` | 写一张出门记录（frontmatter 带 `id: outing:<uuid>`/`session_id`/预算） | ta |
| `ta_sticker` | 按情绪发一张本地表情 | ta |

0.4 移除了 `ta_diary_write`、`ta_self_write`、`ta_impression_write`、`ta_mood_set`：日记与 RECENT 由回顾写，心情由 `ta_feel` 写，主题认识由 `ta_wiki_write` 写。

## 配置参考

`taHome` 由设置页的初始化 / 转生写入；其余字段在设置页对应的配置卡里修改，未出现在设置页的内部字段通过 profile 配置提供。

| 配置 | 默认值 | 说明 |
|---|---|---|
| `taHome` | 空 | Ta 的家目录；首次由用户在初始化页填写，示例 `~/TA`；必须与 Agent preset 会话 cwd 一致 |
| `remeEndpoint` | 空 | ReMe HTTP 地址；示例 `http://127.0.0.1:2333`；留空表示不接入长期记忆 |
| `presets` | `['ta']` | 视为 Ta 的 preset |
| `permissionPreset` | `read-only` | 对 Ta 会话应用的权限 |
| `captureEnabled` | `true` | 是否捕获完成的聊天 turn |
| `captureInterval` | `5` | 每几个完成 turn 封一批 |
| `timezone` | 空（跟随系统） | 日期/时间与每日回顾时间；可填 IANA 时区覆盖 |
| `outboxDir` | `state/capture/outbox` | 相对 `taHome` 的 outbox 目录 |
| `internalSessions` | `state/internal-sessions.json` | 内部 life 会话列表 |
| `sessionMap` | `state/session-map.json` | ReMe 会话与 DSH 会话映射 |
| `jurisdictions` | `[]` | 可查看的只读目录根；空表示不查看任何目录；示例 `~/project` |
| `heartbeatEnabled` | `false` | 是否启用主动消息 |
| `heartbeatActiveStart` / `heartbeatActiveEnd` | `08:00` / `23:00` | 主动消息活跃时段 |
| `maintenanceEnabled` | `true` | 回顾开关（UI 叫回顾） |
| `maintenanceTime` | `23:00` | 每日回顾时间 |
| `maintenanceMaxAttempts` | `2` | 单日最多尝试次数 |
| `maintenanceRetryMinutes` | `30` | 失败后重试间隔 |
| `maintenanceReasoningEffort` | `low` | 回顾直调模型的推理强度 |
| `addressAs` | 空 | 对方的称呼；一行，最多 40 字 |
| `imOwnerOnly` | `true` | IM 视为本人；关闭后 IM 降级为 `reduced` |
| `dreamEnabled` | `true` | 是否在 22:30 调用 ReMe auto_dream |
| `outingCleanupEnabled` | `true` | 是否在 02:00 清理 outing |
| `jurisdictionOutingEnabled` | `true` | 是否在 22:45 创建可查看目录 life 外出 |
| `jurisdictionOutingTime` | `22:45` | 目录外出时间 |
| `outingEnabled` | `true` | 自由出门自动触发 |
| `outingWindowStart` / `outingWindowEnd` | `09:00` / `21:30` | 自动出门时间窗；与辖区/回顾取较早结束点 |
| `outingDeepenWeight` | `60` | 深入权重（0–100），其余为探索 |
| `outingRandomSource` | `hybrid` | `hybrid` / `corpus` / `trend` / `custom` |
| `outingTrendSources` | `['bilibili','moegirl']` | 当下层来源；可加 `zhihu` |
| `outingSuggestEnabled` | `false` | 百度联想词（v1.5，仅保留配置位，首版不启用） |
| `outingSearchProvider` | `web` | 第一版 web |
| `outingMaxPerDay` | `4` | 含辖区的每日 start 上限 |
| `outingStaleMinutes` | `20` | active 超过多少分钟视为陈旧 |
| `outingMaxChars` | `6000` | finish 正文合计上限 |
| `outingBudgetEnabled` | `true` | 是否启用金额上限 |
| `outingBudgetPerDayCny` | `1.00` | 每天 outing 金额上限（元） |
| `outingBudgetPerTripCny` | `0.30` | 单次 outing 金额上限（元） |
| `outingUnpricedTokenCap` | `200000` | 未定价模型的单次 token 兜底 |
| `outingCustomUrl` / `outingCustomJsonPath` / `outingCustomHeader` / `outingCustomTimeoutMs` | 空 / 空 / 空 / `8000` | 自定义随机词接口 |
| `stickerMinGapMinutes` | `30` | 同一会话表情最小间隔分钟；`0` 关闭间隔限制 |
| `stickerMaxPerDay` | `12` | 同一会话每天最多表情数 |
| `autoMemoryTimeoutMs` | `120000` | 写入 ReMe 的超时 |
| `requestTimeoutMs` | `10000` | 搜索等请求超时 |

## 安全模型

- Ta 的工具面使用 allowlist，不依赖“模型自觉”
- 默认 `read-only`，没有 shell / terminal / jobs / run_code
- 通用 `write` / `edit` 不在 ta preset 中
- 文本写入只通过 `ta_*` 受控工具，路径限制在 `$TA_HOME`
- 人格与记忆文件读取统一走 `withinHome` realpath 校验；symlink 指向家外的文件不会被注入
- 只读权限不是目录隔离：模型可以读取当前只读工具允许的路径；能力段按这一事实描述，不声称只能读 `$TA_HOME`
- 设置页 Host API 统一在 `/api/dsh-ta` 前缀下，全部要求认证，只接受 JSON，body 上限 64 KiB，不向前端返回内部堆栈
- 人设 API 只编辑 `SOUL.md`，全部经 `withinHome` 校验；写入使用原子替换
- 生命周期接口必须带显式确认文字；转生只接受当前 `taHome`，不接受任意旧家路径
- 删除旧家是转生的可选动作：需要额外确认文字，要求存在有效 `.ta-home` 标记，并拒绝根目录、用户主目录、当前工作目录（cwd 为 HOME 时例外）、DSH profile / 安装目录、已注册工作区及其祖先
- 可查看目录只读；这类 turn 不 capture
- ReMe 建议只绑定 `127.0.0.1`
- 飞书群聊默认关闭
- 不要把凭据、密钥或 `.env` 放进 `$TA_HOME`

`ta_*` 工具的写入不受 DSH 文件 sandbox 限制，因此插件内部的路径校验是重要防线。修改可查看目录或部署范围时请一起检查这部分。

## 测试

```bash
npm test
```

2026-12-08 本机实测 397 项通过（以 `npm test` 输出为准）。测试覆盖：

- origin / cwd / preset 门控
- 人格与记忆注入顺序、标签、截断与 symlink 越界
- 工具注册与 0.4 工具面
- capture、outbox、去重与 ack
- 可查看目录的文件过滤与对话提取
- mood v2、appraisal、`ta_feel` 限频
- 出门：状态/跨天/次数/陈旧、计划/权重/隐藏候选、记录与旧数据兼容、预算 pre-flight/实时 monitor/中止、seed provider 与词库、API 与客户端静态检查
- 出门提示词包：默认值、覆盖、固定契约、revision 冲突、历史版本、恢复默认、场景生成与完整提示词
- 回顾状态机、锁、runs、素材使用记录、会话游标
- 按目标回顾：日记/最近/ME/USER/情绪子集不推进每日与周更状态
- 素材收集、预算裁剪与两段式 LLM 校验
- 情绪整合、日记、回顾引擎编排与失败保留
- 家初始化、标记与已有文件不覆盖
- 人设 revision、预算与完整提示词；`PUT /persona` 只写 SOUL
- 回顾提示词包：默认值、覆盖、revision 冲突、历史上限、路径与长度校验、runs 记录
- 任务系统：5 个任务注册、任务/阶段素材方案、revision 冲突与恢复、运行时素材筛选、任务详情与按所选路径的只读当前快照完整提示词
- 能力清单来自工具注册表；五类场景构建器
- 生命活动会话清理：心跳/辖区完成删除、未完成保留、普通 Ta 会话不受影响、启动恢复
- ReMe / IM 状态派生与 IM 降级
- 设置路由（称呼、建议、手动回顾、清空建议）、生命周期与路径保护
- usage 记录、callId 去重与本地清零
- runtime rebind

## 开发调试（不进产品设置页）

调试是开发者的一次性需求，不作为产品设置功能发布。脚本只用真实家的副本，输出写 `debug/`：

```bash
npm run debug:task -- --task diary --snapshot ./tmp/ta-home --preview
npm run debug:task -- --task review --step recent --snapshot ./tmp/ta-home --run
```

- `--preview`：复用生产 composer 导出 `request.md`、`tools.json`、`usage.json`、`errors.log`、`meta.json`，不调用模型。
- `--run`：只支持 `diary` 与 `review`（直调、无工具）；读取 `DSH_DEBUG_API_KEY`，可选 `DSH_DEBUG_BASE_URL` / `DSH_DEBUG_MODEL`，费用只写 `debug/usage.json`，不混入正式预算。
- `--snapshot`：必须是真实家的副本；脚本在运行前后比较文件列表与 mtime，发现改动会失败。
- 外出/辖区/普通会话暂只支持 `--preview`；隐藏候选只保留数量，不进入 debug 请求。
- `npm` 包不包含 `scripts/`；该命令只在仓库 checkout 中可用。

## 发布

本包是纯 JavaScript，发布前不需要构建。

```bash
npm test
npm run check
npm pack --dry-run
```

发布使用 tag 触发：

```bash
git tag v0.7.5
git push origin v0.7.5
```

`.github/workflows/ci.yml` 在 push/PR 时验证语法、单测、发布检查和 tarball 内容；`.github/workflows/publish.yml` 只在 `v*` tag 上发布。预发布版本走 `next` dist-tag，正式版本走 `latest`。

首次发布可以二选一：

- 先手动 `npm login && npm publish`，再在 npm 配置 trusted publisher；
- 在 GitHub 仓库添加 `NPM_TOKEN` secret，然后直接推 `v0.7.5` tag，由工作流发布。

首次发布后建议改用 OIDC trusted publishing；此后的 tag 不再需要长期 token。

发布前确认：

- `package.json` 版本与 tag 一致；
- `package.json` 没有 `private: true`；
- `README.md`、`CHANGELOG.md`、`LICENSE` 都在包里；
- `index.js`、`src/host/` 与 `src/client/client.js` 在 `package.json files` 和 tarball 里；
- `cordis.patch.yml` 和 `docs/presets.example.yml` 没有本机绝对路径。

变更记录见 [CHANGELOG.md](CHANGELOG.md)。完整发布步骤见 [docs/RELEASE.md](docs/RELEASE.md)。

## 后续版本（未开启）

- **SOUL 建议处理**：当前只读展示、可清空；后续如需应用建议，由用户手动编辑 SOUL 或另做明确的用户操作入口

self/认识周更已以固定周日的简化形态保留（不在此计划内扩展）；后续如调整节奏，会在 `src/host/maintenance/stages.js` 上迭代。

## 表情包

dsh-TA 的 npm 包不包含第三方表情素材，代码和文档使用 MIT 许可。

用户可以把自行准备的 Pack 放到：

```text
$TA_HOME/stickers/packs/<id>@<version>/
```

Pack 格式、manifest 示例和安装步骤见 [docs/PACKS.md](docs/PACKS.md)。

没有可用 Pack 时，`ta_sticker` 工具不会注册。第三方素材的来源和许可由安装者负责。

## 常见问题

### 看不到 Ta preset

确认 `ta` 已加入 profile patch，并且 preset 的 `id` 正确。修改后重启 DSH。

### Ta 加载失败

先看 preset 配置错误，例如 `tool-todo` 缺少 `allowParallelInProgress`。示例 preset 已包含该配置。

### 会话里没有 `ta_*`

检查：

- cwd 是否是 `$TA_HOME`
- 当前 preset 是否是 `ta`
- 是否通过 subagent 或 side 创建

### 回顾没有自动运行

确认 TA 家已初始化、`maintenanceEnabled` 为 true、当前时间已过 `maintenanceTime`、单日尝试次数没有用完（默认 2 次），并且 DSH 有可用的默认模型。运行记录见 `$TA_HOME/state/runs.jsonl`，状态页「回顾」卡会显示最近运行与下次重试时间。

### 设置页提示“设置接口不可用”

说明 Host 端还是旧版本，或 dsh-ta 没有挂载设置路由。升级 dsh-ta 并重启 DSH，然后刷新页面。旧版本没有 `/api/dsh-ta` 路由，只会显示配置表单。

### 已有 TA 的家打不开或想换路径

- 0.4 只把带有效 `.ta-home` 标记的目录当作 TA 的家；旧目录可以在设置页当作新家重新初始化，初始化只补缺失文件和标记，不覆盖已有文件
- 路径创建后锁定，普通设置里不能编辑
- 要换家请用转生；要删除旧家，在转生时勾选「同时删除旧家」；要重置长期记忆，请在 ReMe 部署里操作

### “去找Ta”打不开

如果这个家还没有注册为工作区，0.5.x 会按路径自动注册后打开；如果仍然失败，确认 `taHome` 与设置页显示的家一致，并刷新页面。未初始化时按钮会提示先去 **设置 → TA 的家** 完成初始化。

### ReMe 不可用

`ta_search` 会报错；capture 会保留 ready 批次并重试。先检查本机 ReMe 服务：

```bash
curl -X POST http://127.0.0.1:2333/health_check \
  -H 'content-type: application/json' -d '{}'
```

再检查配置页「长期记忆（ReMe）」卡片里的地址。

### 飞书没有回复

检查 IM Connect 账号：

- cwd 是否指向 `$TA_HOME`
- preset 是否为 `ta`
- permission 是否为 `read-only`
- privateAccess 白名单
- groupAccess 是否关闭

以及飞书应用是否开启私聊和发消息权限。设置页的 IM 检测会列出不兼容原因；它只读，不会替你改配置。

### 转生后新 TA 不记得旧日记

这是预期行为。转生只保留 ReMe 里的记忆，不复制旧家的 `SOUL.md`、`认识/USER.md`、`diary/`、`notes/`、`state/`；旧家默认仍在旧路径下，除非你在转生时勾选删除旧家。

### 删除旧家后旧对话还能看吗

能。删除旧家只删除本地档案；ReMe 长期记忆、旧 DSH 会话记录和旧 IM 聊天记录都不会被删除。

### 改代码后工具行为没更新

DSH 的热更新不保证替换已注册到 Agent 的工具闭包。修改插件或 profile 配置后，建议完整重启 DSH。

## 卸载

1. 在 Plugin Manager 中禁用或移除 `dsh-TA` bundle；
2. bundle patch 自带的 `ta` preset 会随 bundle 一起移除；只有你另外创建的 preset 才需要手动删；
3. 卸载 bundle 本身不会删除 TA 家。要删除本地档案，可在转生时勾选「同时删除旧家」，或在卸载后自行处理家目录。

## License

MIT
