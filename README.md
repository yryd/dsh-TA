# dsh-TA

一个运行在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里的个人助理适配器，当前版本 **0.4.0**。

> GitHub: [yryd/dsh-TA](https://github.com/yryd/dsh-TA)

Ta 不只是一个聊天人格。它有自己的家目录、长期记忆、日记、自我理解和主题认识；日常聊天、飞书私聊、插件内维护、主动消息和辖区查看都围绕同一份文件与记忆展开。

## 能力（0.4.0）

- **四件套常驻**：`SOUL.md`（2,500）→ `self/ME.md`（2,500）→ `RECENT-MEMORY.md`（1,200）→ `认识/USER.md`（1,200）→ 称呼（`addressAs`）；空文件不输出标题，超限截断并标「已截断」；读取经 `withinHome` realpath，symlink 越界不读
- **直调维护，不建会话**：插件内每 60 秒检查一次；默认每天 23:00 直调 `ctx.llm` 跑 `collect → emotion → diary → recent →（周更 self/认识）→ finalize`，不产生 Session、不 capture、不进搜索
- **状态机与有界重试**：单日单次主运行（默认最多 2 次尝试），失败 30 分钟后重试，第二次失败当天停止；`state/maintenance-state.json` + 原子 `state/maintenance.lock`；每阶段独立 try/catch，失败保留旧文件
- **两段式更新**：判断输出 JSON（`NO_UPDATE`/`DECAY_UPDATE`/`UPDATE`），写作输出完整 Markdown；校验长度、标题和「作为 AI」，失败重试 1 次后保留旧文件
- **素材消费与增量会话**：聊天按 `cwd` 过滤 + `state/session-cursors.json` 增量读取，按「会话 × 本地日」切片（单片 ≤4,000 字、总素材 ≤12,000 字）；消费粒度 `(materialId, targetFile)`，只有成功写出的 artifact 才记账，已消费素材仍进候选但标为背景
- **情绪 v2 与 appraisal**：`ta_feel` 写 `state/appraisals.jsonl` 与 `state/mood.json`；维护只在当天有 appraisal 时整合情绪
- **旧家迁移**：`state/migration.json` 记录迁移状态；旧 MEMORY 全文进 `认识/USER.md`、旧 self 全文进 `self/ME.md`，目标已有内容不覆盖并写 `legacy/`；旧文件一个都不删；旧根 `USER.md` 确认前只读注入
- **纠正与 SOUL 建议**：`ta_correction_record` 写 `state/pending-corrections.json`，下一次对话注入；`ta_soul_propose` 写 `state/soul-proposals.jsonl`（带 `baseRevision`），只有设置页接受才写 SOUL
- **IM 降级**：`imOwnerOnly=false` 或多私聊绑定 → `reduced`，只注入 SOUL；`owner` 才注入四件套 + 称呼
- **设置页四件套状态**：状态页显示四件套存在/字数/上限、最近维护、迁移提示和 SOUL 建议数；人设页只编辑 SOUL 和称呼，不再编辑根 `USER.md`
- 默认只读，不提供 shell / terminal / 通用写文件
- 维护写日记，辖区查看为维护提供当天材料
- 支持 Web 入口和飞书私聊
- 最小表情能力：Ta 偶尔发一张本地表情
- DSH agent 花销账本、导出与本地清零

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

dsh-TA 的 bundle patch 自带 `dsh-ta` 插件行和 `ta` Agent preset，安装 bundle 就会自动添加，卸载时一起移除；`ta-review` preset 只作为旧家兼容保留，不再调度。**不需要手动编辑 profile patch**；`docs/presets.example.yml` 只作为自定义 preset 的参考。

0.4 起维护由插件内定时器直调模型，不再创建或调度 `ta-review` 回顾任务；升级时旧回顾日程任务会被迁移清理。

npm 包名必须使用小写 `dsh-ta`，这是 npm 的命名规则；DSH 中显示的名称是 `dsh-TA`。

### 2. 打开设置

刷新 DSH 页面，打开 **设置 → TA 的家**，默认在 **配置** 标签。

### 3. 创建 TA 的家

在配置页顶部展开 **TA 的家 · 本地档案**，确认路径，然后点击 **创建 TA 的家**：

- 默认路径是 `~/TATA/home`；首次创建时允许改成别的绝对路径，创建后路径即锁定
- 空目录会创建标准目录、默认 `SOUL.md`、空的 `认识/USER.md` 模板和 `.ta-home` 标记
- 0.4 不再创建根 `USER.md`；`RECENT-MEMORY.md` 与 `self/ME.md` 也不随初始化创建，由维护任务按需生成
- 路径已存在时会识别并接管已有内容：**不覆盖**已有的 `SOUL.md` / `认识/USER.md` 和任何其他文件
- 创建失败会显示具体原因，可以修改路径后重试

创建后的家结构：

```text
$TA_HOME/
├── .ta-home              # 家标记；删除旧家只允许删除带有效标记的家
├── SOUL.md               # 我是谁；空家创建时写入默认模板
├── 认识/
│   ├── USER.md           # 我认识的这个人；空家创建时写入空模板
│   └── <主题>.md         # 主题认识，由 ta_wiki_write 维护
├── RECENT-MEMORY.md      # 每日维护按需生成
├── self/
│   ├── ME.md             # 维护按需生成
│   └── history/          # self 旧版本，保留最近 30 份
├── diary/                # 维护生成的日记
├── notes/                # 短笔记
├── outings/              # 出门记录
├── inbox/                # 待跟进
├── legacy/               # 迁移时目标已有内容才写入的副本
└── state/                # 插件状态、维护账本、迁移状态
```

插件只创建 `$TA_HOME`，不会创建 ReMe 的部署目录或数据目录。家创建后初始化就完成了，不需要再点额外的「完成设置」。

### 4. 写「TA 是谁 / 称呼」

家创建后，切到 **人设** 标签：

- **TA 是谁**：编辑 `SOUL.md`，建议预算 2,500 字；超预算显示提示，但**保存时不截断**，注入时截断
- **称呼**：填写对方希望你使用的称呼（`addressAs`，最多 40 字），会作为四件套之后的一行注入
- `认识/USER.md` 由维护任务写，设置页不再直接编辑；旧根 `USER.md` 有内容时，人设页会出现迁移确认卡片
- SOUL 单文件硬上限 5,000 字，超过时保存会被拒绝
- 保存前会先展示「实际注入内容」预览：超预算的部分按预算截断并在预览中标记
- 保存使用 revision 校验：如果文件已被其他会话或手工编辑修改，会提示冲突并保留当前草稿
- 保存成功后，之后开始的 TA 会话使用新内容

也可以直接编辑 `$TA_HOME/SOUL.md`，文件仍是真源。区别是设置页提供预览、预算提示和冲突保护。

### 5. 开始使用

家创建后，点击侧栏的 **去找Ta** 打开 TA 的工作区（`ta` preset）。如果这个家还没有注册为 DSH 工作区，插件会按路径先注册（注册的是已有目录，不会创建或移动文件），然后打开。

ReMe 长期记忆、IM、人设和高级配置都有默认值，可以之后慢慢完善，不阻塞开始使用。

### 从 0.3 升级到 0.4

- 打开设置或插件启动时自动执行旧家迁移（状态写入 `state/migration.json`），可重复执行；已有文件不覆盖
- 旧 `MEMORY.md` 全文复制到 `认识/USER.md`、旧 `self/我.md` 全文复制到 `self/ME.md`；目标已有内容时不覆盖，写 `legacy/` 副本并记 warning；旧文件一个都不删
- 旧根 `USER.md` 保留。设置页「人设」中的迁移卡片确认前，它只读注入并标「旧用户设定（待确认迁移）」；确认后停止注入，可选择并入 `认识/USER.md`、设为称呼或写入 SOUL 规则
- **旧家未确认迁移前，每日维护不会自动运行**（状态卡显示暂停），避免按旧语义写四件套；确认后恢复自动运行
- 旧回顾日程任务在迁移时删除；`ta-review` 预设保留兼容但不再调度，也不再创建回顾会话；`presets` 默认改为 `['ta']`
- 旧 `self/我.md` 仍会双读兜底；`self/history/` 保留最近 30 份；旧日记、出门、笔记和 ReMe 记忆不迁移也不删除
- 老用户缺少 `.ta-home` 标记时会按人设文件识别并补写，不覆盖已有文件

### 已有 TA 的升级（0.2.x → 0.3.0）

- 打开设置时会识别当前 `taHome` 下已有的 TA，不会把已有内容当成空家
- 家已存在且有人设、但缺少 `.ta-home` 时，会自动补写标记；`SOUL.md` / `USER.md` 和其他已有文件一律不覆盖
- 家路径不再出现在普通设置里；要换家请用转生
- 已有的 DSH 会话、IM 记录和旧家文件不会因为升级被迁移或删除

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

首次创建家。默认 `~/TATA/home`，允许首次改一次；空目录写入标准目录、默认 `SOUL.md`、空的 `认识/USER.md` 模板和 `.ta-home` 标记；已有目录只补缺失项、不覆盖；初始化只取决于家，SOUL 和外部连接都可以稍后补；初始化完成后路径锁定。

插件还会在老用户打开设置时自动补齐缺失的标记或目录，并在旧家执行迁移；这一步不会覆盖已有文件。

### 转生

**只保留 ReMe 记忆**：新 TA 不会继承旧人设、旧日记、旧用户档案、旧状态或本地表情状态，全部重新开始。

- 新家必须是空目录或尚不存在的路径；不能等于旧家，不能在旧家内部，也不能是旧家的上级目录
- 不复制旧家的任何文件
- 保留 ReMe 地址和已有记忆，不调用 ReMe 删除接口
- 旧 DSH 会话、旧 IM 聊天记录始终保留
- **旧家默认保留**；勾选「同时删除旧家（本地档案）」并输入 **删除旧家** 后，切换成功才会删除旧家
- 删除旧家会一并删除旧家的人设、日记、笔记、认识、出门记录、本地表情包、待发送记忆和插件状态；不可恢复
- ReMe 长期记忆始终保留；设置页不会删除 ReMe 数据
- 切换 `taHome` 后运行期自动 rebind；旧家的回顾日程任务会被清理，新家不再创建回顾任务（维护由插件内定时器执行）
- 转生/删旧家前会先停止并等待当前维护运行退出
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
mkdir -p ~/TATA/reme
cp docs/reme/docker-compose.yml ~/TATA/reme/docker-compose.yml
cp docs/reme/.env.example ~/TATA/reme/.env
# 编辑 ~/TATA/reme/.env，填入 LLM_BASE_URL / LLM_MODEL_NAME / LLM_API_KEY
chmod 600 ~/TATA/reme/.env
cd ~/TATA/reme && docker compose up -d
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
- 22:30 ReMe 整理、02:00 清理旧出门记录、22:45 辖区人格化查看及时间
- 心跳开关与活跃时段
- 只读辖区
- 时区
- 表情频率：两次表情最小间隔、每个会话每天上限

维护开关/时间/重试与周更日在配置页的「每日维护」卡片；称呼在人设页；ReMe 地址在配置页。0.4.0 的 self/认识周更默认关闭（0.4.1 打开）。

普通设置**不显示家路径编辑**，`taHome` 只走初始化 / 转生。

## 使用

### 日常聊天

Web 里点击 **去找Ta**，或在飞书私聊里直接说话。

Ta 只会对以下会话生效：

- `origin` 为 undefined（不是 subagent / side）
- 当前工作目录是 `$TA_HOME`
- 当前 preset 是 `ta`

其他工作区不会注入 Ta 的人格，也不会出现 `ta_*` 工具。`ta-review` 旧会话不再用于维护，也不会注册写工具。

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

### 辖区

把允许只读的目录配置到 `jurisdictions`。默认示例是 `~/dsh`。

可用工具：

- `ta_visit`：读文件或列目录
- `ta_recent`：只看今天修改的文件和有活动的对话
- `ta_read_session`：读辖区内的 DSH 对话

辖区内容只读，不写入记忆；使用这些工具的 turn 会跳过 capture。

### 每日维护

0.4 起不再创建回顾会话。默认时间线：

| 时间 | 任务 |
|---|---|
| 22:30 | ReMe `auto_dream` |
| 22:45 | 辖区 life 会话：Ta 带人格看当天辖区，写一份辖区 outing |
| 23:00 | 插件内维护：直调模型整理情绪、日记、RECENT、认识/self（周更开启时） |
| 02:00 | 清理已被维护消费的旧 outing |

维护阶段：

```text
collect（素材收集，必须成功）
emotion（当天有 appraisal 才跑）
diary（有当天聊天/出门/笔记素材才跑）
recent（每天判断一次，按需写作）
self / 认识（周更，0.4.0 默认关闭）
finalize（runs/consumption/state/lock）
```

行为要点：

- 插件每 60 秒检查一次，到点才真正启动；不依赖 DSH schedule，不使用 `ta-review` preset
- 维护开关、时间、单日尝试次数、重试间隔、推理强度与周更日在设置 → 配置页的「每日维护」卡片里修改
- 默认每天一次，单日最多 2 次尝试；失败 30 分钟后重试，第二次失败当天停止；`lastSuccessDate` 只在所有必跑阶段 ok/skipped 时写
- 每个阶段独立失败；失败保留旧文件，下一次尝试再补
- 运行记录写 `$TA_HOME/state/runs.jsonl`（最近 400 行），素材消费写 `$TA_HOME/state/material-consumption.json`
- 22:45 辖区出门未结束时最多等 10 分钟；仍在进行则继续维护，日记提示出门记录可能不完整
- `state/maintenance.lock` 是跨进程互斥；陈旧锁按 pid 和开始时间（2 小时）判定
- 旧家未确认迁移前，维护不会自动运行

### 主动消息

`ta_say` 通过已绑定的飞书私聊发送一句主动消息。

从 Web Ta 会话触发最可靠；从飞书会话当前 turn 触发时，目标就是正在运行的自身，工具会跳过。

### 心跳

`heartbeatEnabled` 默认关闭。开启后：

- 每 45 分钟检查一次；
- 只在 `heartbeatActiveStart` 到 `heartbeatActiveEnd` 之间工作；
- 只有 `inbox/` 非空时才创建 life 会话；
- 空 tick 不建会话。

### 表情

Ta 可以在情绪明显或没什么可说时，通过 `ta_sticker` 偶尔发一张本地表情。频率由高级配置里的最小间隔和每日上限控制。

npm 包不含素材；用户按 [docs/PACKS.md](docs/PACKS.md) 把 Pack 放进 `$TA_HOME/stickers/packs/`。没有 Pack 时工具不注册。

### 花销

「状态」页的花销卡片显示 DSH agent 的 token、估算 CNY、轮数和类别汇总；可以导出，也可以在二次确认后清零本地花销记录。账本与价格表说明见 [docs/USAGE.md](docs/USAGE.md)。

维护的直接模型调用也写进同一份账本（`category: maintenance`、`sessionId: maintenance`、每个阶段调用带唯一 `callId`），同一 run 的多次调用不会被去重合并。

只统计 DSH 内的 Ta 会话和维护调用；ReMe 自己的 LLM 调用、余额和充值不在范围内。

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
| `ta_visit` | 只读辖区文件/目录 | ta |
| `ta_recent` | 今天辖区文件和对话 | ta |
| `ta_read_session` | 只读辖区 DSH 会话 | ta |
| `ta_wiki_list` | 列出主题认识页 | ta |
| `ta_wiki_read` | 读一张主题认识页 | ta |
| `ta_wiki_write` | 写主题认识页；拒绝 `认识/USER.md` | ta |
| `ta_feel` | 记录一次情绪评价（appraisal + mood） | ta |
| `ta_correction_record` | 记录对方对自身偏好/事实/规则的纠正 | ta |
| `ta_soul_propose` | 写 SOUL 修改建议，不直接改 SOUL | ta |
| `ta_outing_start` | 开始一次出门 | ta |
| `ta_outing_finish` | 写一张出门记录（frontmatter 带 `id`/`session_id`） | ta |
| `ta_sticker` | 按情绪发一张本地表情 | ta |

0.4 移除了 `ta_diary_write`、`ta_self_write`、`ta_impression_write`、`ta_mood_set`：日记、self、认识、心情由维护任务或 `ta_feel` 更新。

## 配置参考

`taHome` 由设置页的初始化 / 转生写入；其余字段在设置页对应的配置卡里修改。

| 配置 | 默认值 | 说明 |
|---|---|---|
| `taHome` | `~/TATA/home` | Ta 的家目录；必须与 Agent preset 会话 cwd 一致；普通设置不可编辑 |
| `remeEndpoint` | `http://127.0.0.1:2333` | ReMe HTTP 地址；只建议本机回环 |
| `presets` | `['ta']` | 视为 Ta 的 preset；0.4 不再包含 `ta-review` |
| `permissionPreset` | `read-only` | 对 Ta 会话应用的权限 |
| `captureEnabled` | `true` | 是否捕获完成的聊天 turn |
| `captureInterval` | `5` | 每几个完成 turn 封一批 |
| `timezone` | `Asia/Shanghai` | 日期/时间计算时区 |
| `outboxDir` | `state/capture/outbox` | 相对 `taHome` 的 outbox 目录 |
| `internalSessions` | `state/internal-sessions.json` | 内部 life 会话列表 |
| `sessionMap` | `state/session-map.json` | ReMe 会话与 DSH 会话映射 |
| `jurisdictions` | `[~/dsh]` | 只读辖区根目录 |
| `heartbeatEnabled` | `false` | 是否启用心跳 |
| `heartbeatActiveStart` / `heartbeatActiveEnd` | `08:00` / `23:00` | 心跳活跃时段 |
| `maintenanceEnabled` | `true` | 每日维护开关 |
| `maintenanceTime` | `23:00` | 每日维护时间 |
| `maintenanceMaxAttempts` | `2` | 单日最多尝试次数 |
| `maintenanceRetryMinutes` | `30` | 失败后重试间隔 |
| `maintenanceReasoningEffort` | `low` | 维护直调模型的推理强度 |
| `weeklyDay` | `0`（周日） | self/认识周更日 |
| `weeklyUpdateEnabled` | `false` | self/认识周更开关；0.4.0 默认关闭，0.4.1 打开 |
| `addressAs` | 空 | 对方的称呼；一行，最多 40 字 |
| `imOwnerOnly` | `true` | IM 视为本人；关闭后 IM 降级为 `reduced` |
| `reviewScheduleEnabled` | `false` | 只用于清理旧回顾日程任务，不再创建任务 |
| `dreamEnabled` | `true` | 是否在 22:30 调用 ReMe auto_dream |
| `outingCleanupEnabled` | `true` | 是否在 02:00 清理 outing |
| `jurisdictionOutingEnabled` | `true` | 是否在 22:45 创建辖区 life 外出 |
| `jurisdictionOutingTime` | `22:45` | 辖区外出时间 |
| `stickerMinGapMinutes` | `30` | 同一会话表情最小间隔分钟；`0` 关闭间隔限制 |
| `stickerMaxPerDay` | `12` | 同一会话每天最多表情数 |
| `autoMemoryTimeoutMs` | `120000` | 写入 ReMe 的超时 |
| `requestTimeoutMs` | `10000` | 搜索等请求超时 |

## 安全模型

- Ta 的工具面使用 allowlist，不依赖“模型自觉”
- 默认 `read-only`，没有 shell / terminal / jobs / run_code
- 通用 `write` / `edit` 不在 ta preset 中
- 文本写入只通过 `ta_*` 受控工具，路径限制在 `$TA_HOME`
- 四件套读取统一走 `withinHome` realpath 校验；symlink 指向家外的文件不会被注入
- 只读权限不是目录隔离：模型可以读取当前只读工具允许的路径；能力段按这一事实描述，不声称只能读 `$TA_HOME`
- 设置页 Host API 统一在 `/api/dsh-ta` 前缀下，全部要求认证，只接受 JSON，body 上限 64 KiB，不向前端返回内部堆栈
- 人设 API 只编辑 `SOUL.md`，全部经 `withinHome` 校验；根 `USER.md` 只在迁移确认前只读注入；写入使用原子替换
- 生命周期接口必须带显式确认文字；转生只接受当前 `taHome`，不接受任意旧家路径
- 删除旧家是转生的可选动作：需要额外确认文字，要求存在有效 `.ta-home` 标记，并拒绝根目录、用户主目录、当前工作目录（cwd 为 HOME 时例外）、DSH profile / 安装目录、已注册工作区及其祖先
- 辖区只读；辖区 turn 不 capture
- ReMe 建议只绑定 `127.0.0.1`
- 飞书群聊默认关闭
- 不要把凭据、密钥或 `.env` 放进 `$TA_HOME`

`ta_*` 工具的写入不受 DSH 文件 sandbox 限制，因此插件内部的路径校验是重要防线。修改辖区或部署范围时请一起检查这部分。

## 测试

```bash
npm test
```

2026-12-04 本机实测 277 项通过。测试覆盖：

- origin / cwd / preset 门控
- 四件套注入顺序、标签、截断与 symlink 越界
- 旧家迁移、旧 USER 确认前注入、`legacy/` 副本
- 工具注册与 0.4 工具面
- capture、outbox、去重与 ack
- 辖区文件过滤与辖区对话提取
- mood v2、appraisal、`ta_feel` 限频
- outing、出门 id 与清理
- 维护状态机、锁、runs、消费账本、会话游标
- 素材收集、预算裁剪与两段式 LLM 校验
- 情绪整合、日记、维护引擎编排与失败保留
- 家初始化、标记与已有文件不覆盖
- 人设 revision、预算与预览；`PUT /persona` 只写 SOUL
- ReMe / IM 状态派生与 IM 降级
- 设置路由（称呼、建议、迁移、手动维护）、生命周期与路径保护
- usage 账本、callId 去重与本地清零
- runtime rebind

## 发布

本包是纯 JavaScript，发布前不需要构建。

```bash
npm test
npm run check
npm pack --dry-run
```

发布使用 tag 触发：

```bash
git tag v0.4.0
git push origin v0.4.0
```

`.github/workflows/ci.yml` 在 push/PR 时验证语法、单测、发布检查和 tarball 内容；`.github/workflows/publish.yml` 只在 `v*` tag 上发布。预发布版本走 `next` dist-tag，正式版本走 `latest`。

首次发布可以二选一：

- 先手动 `npm login && npm publish`，再在 npm 配置 trusted publisher；
- 在 GitHub 仓库添加 `NPM_TOKEN` secret，然后直接推 `v0.4.0` tag，由工作流发布。

首次发布后建议改用 OIDC trusted publishing；此后的 tag 不再需要长期 token。

发布前确认：

- `package.json` 版本与 tag 一致；
- `package.json` 没有 `private: true`；
- `README.md`、`CHANGELOG.md`、`LICENSE` 都在包里；
- `maintenance/`、`records.js`、`settings/migration.js` 在 `package.json files` 和 tarball 里；
- `cordis.patch.yml` 和 `docs/presets.example.yml` 没有本机绝对路径。

变更记录见 [CHANGELOG.md](CHANGELOG.md)。完整发布步骤见 [docs/RELEASE.md](docs/RELEASE.md)。

## 后续版本（0.4.1 计划，未开启）

- **self/认识周更**：`weeklyUpdateEnabled` 目前默认 false；0.4.1 打开周期更新
- **纠正自动整合**：当前纠正写入后会在对话中注入，但不会自动标 `integrated`；0.4.1 由周更整合并标记
- **SOUL 建议队列 UI 完善**：当前只有建议队列与接受/拒绝 API，0.4.1 完善列表与 diff 交互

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

确认 `ta` 已加入 profile patch，并且 preset 的 `id` 正确。修改后重启 DSH。0.4 不再需要 `ta-review` preset 来执行维护。

### Ta 加载失败

先看 preset 配置错误，例如 `tool-todo` 缺少 `allowParallelInProgress`。示例 preset 已包含该配置。

### 会话里没有 `ta_*`

检查：

- cwd 是否是 `$TA_HOME`
- 当前 preset 是否是 `ta`
- 是否通过 subagent 或 side 创建

### 升级到 0.4 后维护没有自动运行

先看设置页状态卡：旧根 `USER.md` 尚未确认迁移时，维护会暂停。到 **人设** 标签完成迁移确认（并入认识 / 设为称呼 / 写入 SOUL 规则）后，维护会在下一个检查周期恢复。也确认 `maintenanceEnabled` 为 true、当前时间已过 `maintenanceTime`。

### 设置页提示“设置接口不可用”

说明 Host 端还是旧版本，或 dsh-ta 没有挂载设置路由。升级 dsh-ta 并重启 DSH，然后刷新页面。旧版本没有 `/api/dsh-ta` 路由，只会显示配置表单。

### 已有 TA 的家打不开或想换路径

- 打开设置时插件会识别已有 TA；缺少 `.ta-home` 会自动补标记，不覆盖已有文件
- 路径创建后锁定，普通设置里不能编辑
- 要换家请用转生；要删除旧家，在转生时勾选「同时删除旧家」；要重置长期记忆，请在 ReMe 部署里操作

### “去找Ta”打不开

如果这个家还没有注册为工作区，0.4.0 会按路径自动注册后打开；如果仍然失败，确认 `taHome` 与设置页显示的家一致，并刷新页面。未初始化时按钮会提示先去 **设置 → TA 的家** 完成初始化。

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
