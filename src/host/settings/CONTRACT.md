# dsh-ta 设置页内部契约（0.3.0）

本文件只服务实现，不随 npm 发布。所有 UI 文案中文。路径安全以 realpath 后比较为准。

## 错误

`settings/errors.js`

```js
export class SettingsError extends Error {
  constructor(status, code, message) // status: 400/403/404/409/413/415/500
}
export function badRequest(code, message)   // 400
export function conflict(code, message)     // 409
export function unsupportedMedia()          // 415
export function tooLarge()                  // 413
export function internal()                  // 500（不向前端返回内部堆栈）
```

路由层只把 `SettingsError.message` 返回前端；未知异常返回
`{ ok:false, error:{ code:'INTERNAL', message:'操作失败，请查看 Host 日志' } }`，并记录日志。

## 默认值与常量

`settings/defaults.js`

```js
export const HOME_MARKER = '.ta-home'
export const PERSONA_BUDGETS = { soul: 2000, user: 4000 }
export const PERSONA_MAX_CHARS = { soul: 5000, user: 5000 }
export const REQUIRED_DIRS = ['diary', 'notes', '认识', 'outings', 'inbox', 'state']
export const DEFAULT_SOUL_TEMPLATE = '...'
export const DEFAULT_USER_TEMPLATE = '...'
export const BODY_LIMIT_BYTES = 64 * 1024
```

## 家与路径

`settings/home.js`

```js
export function expandUserPath(raw)                  // ~ / ~/x / 绝对路径 -> 绝对路径
export function physicalPath(path)                   // 存在则 realpath；不存在则解析最近存在祖先
export function validateHomePath(raw)                // -> { path, physical }；失败抛 SettingsError(400)
export function validateNewHome(oldHome, raw)        // -> { path, physical, existed }；旧家内部/上级、非空目录拒绝
export function readHomeMarker(home)                 // -> { exists, valid, version?, createdAt? }
export function writeHomeMarker(home, meta)          // 已存在不覆盖；返回 boolean
export function ensureHome(home)                     // -> { path, created, adopted, marked, createdDirs, createdFiles }
export function isTaHome(home)                       // 目录存在 + 标记有效
export function assertDestroyableHome(home, options) // 标记/受保护路径校验；返回 physical 路径
```

- `ensureHome` 只创建缺失目录和文件；已有 `SOUL.md` / `USER.md` 永不覆盖。
- `assertDestroyableHome(home, { ctx })` 的保护路径：`/`、`/home`、`os.homedir()`、
  `process.cwd()`、`process.env.DSH_PROFILE_DIR`、`workspaceRegistry.list()` 的路径；
  目标等于保护路径、或是保护路径的祖先目录时拒绝。目标位于 `process.cwd()` 或
  DSH profile 目录内部也拒绝；位于用户主目录内部允许（默认家就是这种）。
- 删除旧家必须存在 `.ta-home` 且内容可解析。

## 人设

`settings/persona.js`

```js
export function readPersona(config)          // { soul, user, soulRevision, userRevision, budgets, warnings }
export function writePersona(config, input)  // 兼容旧全量保存 { soul, user, soulRevision, userRevision }
export function writePersonaField(config, input) // { field:'soul'|'user', content, revision }
                                             // -> { field, content, revision, budgets, warnings }；不匹配抛 409
export function personaPreview(config, input) // { text, truncated: { soul, user } }，用于保存前预览
```

- 只读写 `SOUL.md` / `USER.md`，全部经 `withinHome`。
- revision = `sha256:<hex>`（UTF-8 内容；文件不存在按空串）。
- 空内容允许保存；超过 budget 返回 warning，不截断；超过 `PERSONA_MAX_CHARS` 返回 400。
- 写入串行化并使用 `writeAtomic`。

## 状态

`settings/status.js`

```js
export async function readStatus(host) // host = { ctx, config, lifecycle }
```

返回 `data`：

```js
{
  initialized, lifecycle,      // 'initialized' | 'uninitialized' | 'reincarnating'
  home, homeMarked, writable, existing,
  persona: { soul, user, soulChars, userChars, soulBudget, userBudget },
  generated: { memory, self, diaryCount, latestDiary },
  reme: { state: 'connected'|'disconnected'|'error', endpoint, checkedAt, message? },
  im: { installed, compatible, accounts: [ ... ] },
  updatedAt
}
```

- `initialized` = 家目录存在且 `SOUL.md`、`USER.md` 去空白后都非空。
- 状态是派生数据，不写状态文件。ReMe 健康检查最多 1.5s，失败降级不抛错。
- IM 账号只返回安全字段：`id,name,platform,compatible,cwd,agentPreset,privateAccess,groupAccess,bound,reasons`。
  不返回 appSecret / config / chatId。

## IM

`settings/im.js`

```js
export function readImState(config) // { installed, compatible, accounts, error? }
```

只读 `config.imConnectDir/channels.json` 与 `sessions.json`。兼容判定：
`realPath(cwd) === realPath(config.taHome)`、`agentPreset === 'ta'`、
`groupAccess === 'disabled'`、`privateAccess === 'approved'`、`enabled !== false`。

## 回顾任务

`settings/schedule.js`

```js
export async function removeReviewSchedule(ctx, home, logger) // 返回 { removed, skipped, warnings }
export async function ensureReviewSchedule(ctx, config)       // 返回 { created, existing }
export async function reconcileReviewSchedule(ctx, config, previousHome, logger)
```

- 用 `schedule.catalog()`（没有则 `schedule.list({active:true})`）读取任务。
- 识别：`title === REVIEW_TITLE` 且 `target.kind` 为 `new_once`/`new` 且
  `target.create.cwd` 与 home realpath 相同。没有 cwd 时，只有唯一一个同名任务才删除；
  多个同名任务时跳过并记 warning，绝不删除用户自建任务。
- `reconcile` 先删除旧家的回顾任务，再为当前家确保存在一个。

## 运行期

`runtime-manager.js`

```js
export class RuntimeManager {
  constructor({ ctx, config, isTaSession, internalSessionIds, recordSessionMap, logger })
  start()      // 家存在才创建 Outbox/Capture；返回 runtime 句柄
  stop()       // 停 capture、清所有定时器；可重复调用
  rebind()     // stop + start，返回新句柄
  handle(session, event)
  handleDispose(session)
  get running()
  get home()
}
```

`runtime.js` 中 `startDreamClock` / `startHeartbeat` / `startOutingCleanup` /
`startJurisdictionOuting` 改为**返回 cleanup 函数**，不再自己 `ctx.effect`。
`ensureReviewSchedule` 移到 `settings/schedule.js`，`runtime.js` 不再导出。

## 生命周期

`settings/lifecycle.js`

```js
export function createLifecycleQueue() // (fn) => Promise，串行执行
export async function reincarnate(host, input) // input { newHome, confirm:'转生', deleteOldHome?:boolean, deleteConfirm?:'删除旧家' }
export async function initializeHome(host, input) // input { path }
```

`host = { ctx, config, runtime, lifecycle, queue, logger, configEditor }`。
转生响应：`{ previousHome, home, oldHomeDeleted, warnings }`。默认保留旧家；`deleteOldHome:true` 时必须同时提供 `deleteConfirm:'删除旧家'`。
`lifecycle` 是可变对象：`{ operation: null | 'reincarnating' }`。
所有写操作在同一 queue 中串行。转生失败要恢复到可用 runtime。
`initializeHome` 同时承担“已有 TA 缺标记补写”：家已存在且有人设时只补标记、不覆盖。

## 路由

`settings/routes.js`

```js
export const ROOT = '/api/dsh-ta'
export function mountSettingsRoutes(ctx, config, host)
export async function dispatch(host, { method, path, body }) // 测试和 HTTP 共用
```

路径与方法：

```text
GET  /status
GET  /persona
PUT  /persona        // 单字段 { field:'soul'|'user', content, revision }；也兼容旧全量
POST /home/init
POST /lifecycle/reincarnate
GET  /integrations
```

- `kind: 'prefix'`, `path: ROOT`, `auth: 'required'`。
- 只接受 JSON（POST/PUT）；`content-type: application/json`；body 上限 64 KiB。
- 响应统一 `{ ok:true, data }` / `{ ok:false, error:{ code, message } }`。
- 405 带 `Allow`；404 未知子路径。
- 不向客户端返回内部异常堆栈。

## Client

`client.js` 单文件，React 由模块表提供，不 import DSH Client 包。

API 基线 `/api/dsh-ta`：

花销账本另有独立前缀 `/api/dsh-ta/usage`（同样要求认证）：
`GET /`、`GET /export.csv`、`GET /export.json`、`POST /reset`（body `{ confirm:'清零' }`）。


```text
GET  /status       -> data 同 settings/status.js
GET  /persona      -> data 同 readPersona
PUT  /persona      -> body { field:'soul'|'user', content, revision }（单字段保存）
POST /home/init    -> body { path }
POST /lifecycle/reincarnate -> body { newHome, confirm:'转生', deleteOldHome?, deleteConfirm? }
GET  /integrations -> { reme, im }
```

页面采用顶部四标签，顺序固定：`配置`、`人设`、`状态`、`高级`，不做好步骤向导。
`配置` 页顶部是折叠的 `TA 的家`，中部是 ReMe 长期记忆卡和 IM 只读检测卡，底部是服务就绪条；不再有独立完成设置卡片；
`人设` 页的 SOUL / USER 各自独立保存；`状态` 页以只读统计为主，花销卡可二次确认清零；`高级` 页继续走 `configForms`
（捕获、夜间回顾、心跳、辖区、时区、表情），但**不显示/不提交 taHome**，也不再提供 ReMe 数据目录。
