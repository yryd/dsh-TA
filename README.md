# dsh-TA

一个运行在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里的个人助理适配器。

> GitHub: [yryd/dsh-TA](https://github.com/yryd/dsh-TA)

Ta 不只是一个聊天人格。它有自己的家目录、长期记忆、日记、自述、笔记和主题知识；日常聊天、飞书私聊、夜间回顾、主动消息和辖区查看都围绕同一份文件与记忆展开。

- 默认只读，不提供 shell / terminal / 通用写文件
- 人格与文件绑定在 Ta 的 home 内
- 受控工具是唯一写入入口
- 夜间回顾写日记，辖区查看为回顾提供当天材料
- 支持 Web 入口和飞书私聊
- 最小表情能力：Ta 偶尔发一张本地表情
- DSH agent 花销账本与导出
- 自带「设置 → TA 的家」配置面板

## 环境要求

| 组件 | 要求 |
|---|---|
| DSH | `0.2.3-alpha.3` 或同系列兼容版本（见 `package.json` 的 `engines.dsh`） |
| Runtime | DSH 自带 Node.js，无需单独安装 |
| ReMe | 可选，`0.4.2.3`，仅本机访问；用于记忆检索和捕获，不启用则记忆能力不可用 |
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

dsh-TA 的 bundle patch 自带：

- `dsh-ta` 插件行
- `ta` Agent preset
- `ta-review` Agent preset

所以安装 bundle 就会自动添加 preset，卸载 bundle 时这三行一起移除。**不需要手动编辑 profile patch**；`docs/presets.example.yml` 只作为自定义 preset 的参考。

npm 包名必须使用小写 `dsh-ta`，这是 npm 的命名规则；DSH 中显示的名称是 `dsh-TA`。

### 2. 准备 Ta 的家

```bash
mkdir -p ~/TATA/home
```

```text
~/TATA/home/
├── SOUL.md          # 必需，人格设定
├── USER.md          # 必需，用户设定
├── MEMORY.md        # 可选；长期印象
├── self/我.md        # 可选；自我理解
├── diary/           # 回顾生成
├── notes/           # 短笔记
├── 认识/             # 主题知识
├── outings/         # 出门记录
├── inbox/           # 待跟进
└── state/           # 插件状态
```

`SOUL.md` 和 `USER.md` 由用户编写，插件不会替你生成。

### 3. 注册工作区

在 DSH 中把 `~/TATA/home` 注册为工作区。建议标题为 `home`；「去找Ta」会按设置里的 `taHome` 查找。

### 4. 在设置里配置

打开 **设置 → TA 的家**。第一次使用只需要确认：

- Ta 的家目录：`~/TATA/home`
- 只读辖区：`~/dsh`（按需修改）
- 时区：`Asia/Shanghai`
- ReMe 地址：如果使用 ReMe，默认 `http://127.0.0.1:2333`

保存是原子写入，配置字段即时生效，不需要手动改 YAML。

### 5. 可选：ReMe 记忆服务

dsh-TA 的核心身份、工具和日记不依赖 ReMe；只有 `ta_search`、自动记忆和 `auto_dream` 需要它。

ReMe 是外部 HTTP 服务，不会被 npm/Plugin Manager 自动安装。参考 [`docs/reme/docker-compose.yml`](docs/reme/docker-compose.yml)：

```bash
mkdir -p ~/TATA/reme
cp docs/reme/docker-compose.yml ~/TATA/reme/docker-compose.yml
cp docs/reme/.env.example ~/TATA/reme/.env
# 编辑 ~/TATA/reme/.env，填入 LLM_BASE_URL / LLM_MODEL_NAME / LLM_API_KEY
chmod 600 ~/TATA/reme/.env
cd ~/TATA/reme && docker compose up -d
```

然后把设置里的 ReMe 地址指向 `http://127.0.0.1:2333`。ReMe 只绑定回环地址；不要把 API Key 或 `.env` 放进 `$TA_HOME`。

### 6. 可选：飞书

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

### 7. 验证

刷新页面后：

1. 点击 **去找Ta**；
2. 确认打开的是 `TA` 会话，工作区是 `~/TATA/home`；
3. 在会话里问“你有哪些工具？”；
4. Ta 应能看到 `ta_*`，但看不到 `bash`、`write`、`edit`、`terminal_*` 或 Office/MCP 写工具。

## 使用

### 日常聊天

Web 里点击 **去找Ta**，或在飞书私聊里直接说话。

Ta 只会对以下会话生效：

- `origin` 为 undefined（不是 subagent / side）
- 当前工作目录是 `$TA_HOME`
- 当前 preset 是 `ta` 或 `ta-review`

其他工作区不会注入 Ta 的人格，也不会出现 `ta_*` 工具。

### 设置面板

打开 **设置 → TA 的家**，可以直接编辑：

- Ta 的家目录
- ReMe 地址
- 只读辖区
- 捕获开关与批次间隔
- 22:30 ReMe 整理、02:00 清理
- 22:45 辖区人格化查看
- 心跳与活跃时段
- 时区

保存后面板会写入当前 profile；这些字段是 volatile 配置，正在运行的插件会直接读到新值。设置项使用与 `cordis.patch.yml` 相同的配置命名空间，不会另建一份隐藏配置。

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

### 夜间回顾

默认时间线：

| 时间 | 任务 |
|---|---|
| 22:30 | ReMe `auto_dream` |
| 22:45 | 辖区 life 会话：Ta 带人格看当天辖区，写一份辖区 outing |
| 23:00 | 回顾会话：读当天 outings，写日记/自述/笔记/认识 |
| 02:00 | 清理已被回顾消费的旧 outing |

回顾需要 `ta-review` preset。写工具只在回顾会话暴露：

- `ta_diary_write`
- `ta_self_write`
- `ta_wiki_write`
- `ta_impression_write`
- `ta_note_add`
- `ta_mood_set`

### 主动消息

`ta_say` 通过已绑定的飞书私聊发送一句主动消息。

从 Web Ta 会话触发最可靠；从飞书会话当前 turn 触发时，目标就是正在运行的自身，工具会跳过。

### 心跳

`heartbeatEnabled` 默认关闭。开启后：

- 每 45 分钟检查一次；
- 只在 `heartbeatActiveStart` 到 `heartbeatActiveEnd` 之间工作；
- 只有 `inbox/` 非空时才创建 life 会话；
- 空 tick 不建会话。

## 工具清单

| 工具 | 用途 | 会话 |
|---|---|---|
| `ta_search` | 检索 ReMe 长期记忆 | ta / ta-review |
| `ta_memory_find` | 搜历史原话 | ta / ta-review |
| `ta_memory_read` | 按路径读文件 | ta / ta-review |
| `ta_diary_read` | 读某天日记 | ta / ta-review |
| `ta_note_add` | 追加短笔记（最多 80 条） | ta / ta-review |
| `ta_capabilities` | 列出当前实际工具 | ta / ta-review |
| `ta_say` | 主动对飞书说一句 | ta / ta-review |
| `ta_visit` | 只读辖区文件/目录 | ta / ta-review |
| `ta_recent` | 今天辖区文件和对话 | ta / ta-review |
| `ta_read_session` | 只读辖区 DSH 会话 | ta / ta-review |
| `ta_outing_start` | 开始一次出门 | ta |
| `ta_outing_finish` | 写一张出门记录 | ta |
| `ta_diary_write` | 写今天日记 | ta-review |
| `ta_self_write` | 更新自我理解 | ta-review |
| `ta_wiki_write` | 写认识页 | ta-review |
| `ta_impression_write` | 更新长期印象 | ta-review |
| `ta_mood_set` | 更新心情/精力/注意力 | ta-review |
| `ta_sticker` | 按情绪发一张本地表情 | ta |

## 配置参考

| 配置 | 默认值 | 说明 |
|---|---|---|
| `taHome` | `~/TATA/home` | Ta 的家目录，必须与 Agent preset 会话 cwd 一致 |
| `remeEndpoint` | `http://127.0.0.1:2333` | ReMe HTTP 地址；只建议本机回环 |
| `presets` | `[ta, ta-review]` | 视为 Ta 的 preset |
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
| `reviewScheduleEnabled` | `true` | 是否创建 23:00 回顾任务 |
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
- 辖区只读；辖区 turn 不 capture
- ReMe 建议只绑定 `127.0.0.1`
- 飞书群聊默认关闭
- 不要把凭据、密钥或 `.env` 放进 `$TA_HOME`

`ta_*` 工具的写入不受 DSH 文件 sandbox 限制，因此插件内部的路径校验是重要防线。修改辖区或部署范围时请一起检查这部分。

## 测试

```bash
npm test
```

测试覆盖：

- origin / cwd / preset 门控
- 工具注册与 review 工具面
- capture、outbox、去重与 ack
- 当天辖区文件过滤
- 辖区对话提取
- mood 状态
- outing 与清理

## 发布

本包是纯 JavaScript，发布前不需要构建。

```bash
npm test
npm run check
npm pack --dry-run
```

发布使用 tag 触发：

```bash
git tag v0.1.0
git push origin v0.1.0
```

`.github/workflows/ci.yml` 在 push/PR 时验证语法、单测、发布检查和 tarball 内容；`.github/workflows/publish.yml` 只在 `v*` tag 上发布。预发布版本走 `next` dist-tag，正式版本走 `latest`。

首次发布可以二选一：

- 先手动 `npm login && npm publish`，再在 npm 配置 trusted publisher；
- 在 GitHub 仓库添加 `NPM_TOKEN` secret，然后直接推 `v0.1.0` tag，由工作流发布。

首次发布后建议改用 OIDC trusted publishing；此后的 tag 不再需要长期 token。

发布前确认：

- `package.json` 版本与 tag 一致；
- `package.json` 没有 `private: true`；
- `README.md`、`CHANGELOG.md`、`LICENSE` 都在包里；
- `cordis.patch.yml` 和 `docs/presets.example.yml` 没有本机绝对路径。

变更记录见 [CHANGELOG.md](CHANGELOG.md)。完整发布步骤见 [docs/RELEASE.md](docs/RELEASE.md)。

### 花销

「TA 的家」顶部显示 DSH agent 的 token、估算 CNY、轮数和类别汇总。账本与价格表说明见 [docs/USAGE.md](docs/USAGE.md)。

只统计 DSH 内的 Ta 会话；ReMe 自己的 LLM 调用、余额和充值不在范围内。

### 表情

Ta 可以在情绪明显或没什么可说时，通过 `ta_sticker` 偶尔发一张本地表情。

npm 包不含素材；用户按 [docs/PACKS.md](docs/PACKS.md) 把 Pack 放进 `$TA_HOME/stickers/packs/`。没有 Pack 时工具不注册。

## 常见问题

### 看不到 Ta preset

确认 `ta` / `ta-review` 已加入 profile patch，并且 preset 的 `id` 正确。修改后重启 DSH。

### Ta 加载失败

先看 preset 配置错误，例如 `tool-todo` 缺少 `allowParallelInProgress`。示例 preset 已包含该配置。

### 会话里没有 `ta_*`

检查：

- cwd 是否是 `$TA_HOME`
- 当前 preset 是否是 `ta` / `ta-review`
- 是否通过 subagent 或 side 创建

### “去找Ta”要求选择工作区

确认 `~/TATA/home` 已注册为工作区，并且刷新页面。按钮只使用已注册工作区，不会自动创建未分组会话。

### ReMe 不可用

`ta_search` 会报错；capture 会保留 ready 批次并重试。先检查：

```bash
curl http://127.0.0.1:2333/status
```

### 飞书没有回复

检查 im-connect 账号：

- cwd
- preset
- permission
- privateAccess 白名单
- groupAccess

以及飞书应用是否开启私聊和发消息权限。

### 改代码后工具行为没更新

DSH 的热更新不保证替换已注册到 Agent 的工具闭包。修改插件或 profile 配置后，建议完整重启 DSH。

## 卸载

1. 在 Plugin Manager 中禁用或移除 `dsh-TA` bundle；
2. bundle patch 自带 `ta` / `ta-review` preset，移除 bundle 时会自动移除；只有你另外创建的 preset 才需要手动删；
3. 视需要保留或删除 `$TA_HOME`；插件不会主动删除 Ta 的文件。

## 表情包

dsh-TA 的 npm 包不包含第三方表情素材，代码和文档使用 MIT 许可。

用户可以把自行准备的 Pack 放到：

```text
$TA_HOME/stickers/packs/<id>@<version>/
```

Pack 格式、manifest 示例和安装步骤见 [docs/PACKS.md](docs/PACKS.md)。

没有可用 Pack 时，`ta_sticker` 工具不会注册。第三方素材的来源和许可由安装者负责。


## License

MIT
