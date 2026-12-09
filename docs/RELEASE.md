# 发布

本包是纯 JavaScript，发布就是版本化的 npm 包加对应的 Git tag。

0.5 结构重整后，包入口是根 `index.js`（薄壳），Host 实现位于 `src/host/`，设置页客户端是单文件 `src/client/client.js`（`package.json` 的 `exports["./client"]` 指向它）。

## 1. 准备

```bash
npm ci
npm test
npm run check
npm pack --dry-run
```

发布前完整跑一遍：

```bash
npm test && npm run check && npm pack --dry-run
```

测试数量以 `npm test` 输出为准（2026-12-05 本机为 287 项通过）。不要直接把本文档里的数字抄进发布说明。

发布前还要确认 CI 工作流的语法检查路径已指向当前文件布局（`index.js`、`src/client/client.js`），不要继续检查已删除的根 `client.js`。

`npm run check` 验证：

- package 元数据与 license
- `dsh.bundle` 与 web client manifest
- 必需的发布文件
- 发布的文档与配置中没有本机绝对路径

另外确认 `npm pack --dry-run` 的文件列表里包含：

- `index.js`（根入口薄壳：`export * from './src/host/index.js'`）
- `src/host/`（Host 实现：storage/、state/、tools/、maintenance/、settings/、usage/ 等）
- `src/client/client.js`（设置页客户端；DSH 客户端插件只加载这一个文件）
- `cordis.patch.yml`（bundle patch：`dsh-ta` 插件行 + `ta` preset）

## 2. 版本与 changelog

1. 更新 `package.json` 的 `version`。
2. 在 `CHANGELOG.md` 顶部加同版本条目。
3. 提交改动。

语义化版本：

- `0.x.y`：公开接口仍在变化
- `x.y.z`：设置/配置接口稳定后

## 3. 打 tag 与发布

```bash
git tag v0.7.5
git push origin v0.7.5
```

`.github/workflows/publish.yml` 在 `v*` tag 上运行：

1. 校验 tag 与 `package.json.version` 一致
2. 跳过 npm 上已存在的版本
3. 安装依赖、跑测试与发布检查
4. 通过 npm trusted publishing（OIDC）发布

预发布版本（如 `0.5.0-beta.1`）发布到 `next` dist-tag，正式版本发布到 `latest`。

仓库默认不保存长期 `NPM_TOKEN`。工作流支持两种认证方式：

- **Trusted publishing（首次发布后推荐）**：在 npm 包上配置本 GitHub 仓库与 workflow 的 trusted publisher，工作流使用 OIDC，不需要长期 token。
- **首次 tag 发布**：在仓库添加名为 `NPM_TOKEN` 的 secret，填入能发布 `dsh-ta` 的 npm granular/automation token；发布步骤只在本次运行中把它导出为 `NODE_AUTH_TOKEN`。

npm trusted publishing 只能为已经存在的包配置，所以首次发布通常需要二选一：`npm login` 后手动 `npm publish`，或用 `NPM_TOKEN` secret 走 tag 工作流。之后的版本可以改用 OIDC trusted publishing。

## 4. 发布后

验证：

```bash
npm view dsh-ta@0.7.5 version
```

在干净的 DSH profile 里安装发布版本：

```bash
dsh plugin --profile <profile> add dsh-ta
```

然后打开 **设置 → TA 的家**，确认：

- 配置能读写并即时生效；
- 配置页不再有默认 home/ReMe，也没有重复的服务就绪条；状态页显示人格文件、回顾记录与 SOUL 建议；
- 人设页只编辑 SOUL 与称呼；
- 状态页有回顾状态与「立即回顾」；高级页只保留回顾设置。

回顾由官方 Schedule 触发，每次新建空会话并删除；发布后确认 `TA 回顾` 任务只出现一个，运行记录与状态页一致。

## 回滚

不要重复发布同一个版本。发布坏了：

```bash
npm deprecate dsh-ta@<bad-version> "use 0.7.5"
```

然后发布修复后的 patch 版本。
