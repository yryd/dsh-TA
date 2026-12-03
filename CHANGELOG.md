# Changelog

## 0.3.0 — 2026-12-03

- 设置页 Host API：统一前缀 `/api/dsh-ta`，提供 `GET /status`、`GET|PUT /persona`、`POST /home/init`、`POST /lifecycle/reincarnate`、`POST /lifecycle/destroy`、`GET /integrations`；全部要求认证，只接受 JSON，body 上限 64 KiB，统一 `{ ok, data }` / `{ ok: false, error }`，覆盖 400/404/405/409/413/415/500，不向前端返回内部堆栈
- 单页设置面板：TA 状态 → TA 的家 → TA 是谁 → 关于你 → 连接 → TA 写的东西 → 完成设置；高级配置折叠在底部，花销卡保留
- 家的初始化：空目录生成标准目录、默认 `SOUL.md` / `USER.md` 和 `.ta-home` 标记；已有目录只补缺失项，绝不覆盖已有文件；老用户缺标记时自动补写；默认 `~/TATA/home`，首次创建可改一次，创建后路径锁定
- 人设编辑器：远程读写 `SOUL.md` / `USER.md`，revision 为内容 sha256；并发保存返回 409 `PERSONA_CONFLICT` 并保留草稿；保存前预览实际注入内容；超预算（SOUL 2000 / USER 4000 字）只提示不截断，硬上限 5000 字；原子写入
- 连接检测：ReMe `POST /health_check` 最多等 1.5 秒，返回已连接 / 未连接 / 异常；IM Connect 只读 `channels.json` / `sessions.json`，按 cwd realpath、`agentPreset`、私聊、群聊关闭判断兼容性，只展示安全字段，不写 IM 配置
- 路径锁定：普通设置不再显示、也不再提交 `taHome`；家路径只由初始化、转生、销毁写入 profile 配置
- 转生：保留 ReMe 记忆和旧家，换一个全新空家；不复制旧文件；旧 DSH 会话、旧 IM 记录不动；切换 `taHome` 后运行期 rebind；确认文字“转生”
- 高级销毁：删除带有效 `.ta-home` 标记的当前本地档案；长期记忆（ReMe）默认保留，只有显式选择清空、配置 `remeDataDir` 并输入“清空记忆”确认后，才通过 docker compose 停服务、删除并重建 ReMe workspace、重启并健康检查；确认文字“销毁”；默认不备份；旧 DSH / IM 聊天记录不处理
- 路径安全：销毁拒绝根目录、`/home`、用户主目录、当前工作目录、DSH profile / 安装目录、已注册工作区及其祖先；拒绝删除 DSH profile / 安装目录内部的路径；转生新家不能等于旧家、位于旧家内部或成为旧家上级
- 运行期 rebind：新增 `RuntimeManager`，统一管理 Capture、Outbox 和定时器；换家时先 stop、再切换配置、再 start，旧的 capture/outbox 不再写旧家；定时器清理函数可重复调用
- 回顾任务迁移：`settings/schedule.js` 按标题与目标 cwd（realpath）识别旧家的回顾任务并删除，缺少 cwd 时只在全库唯一同名任务下保守匹配，绝不删除用户自建任务；转生后为新家确保存在一个每日回顾任务
- 测试：`npm test` 共 165 个用例全部通过（2026-12-03 本机）；新增家初始化、人设、状态、IM、设置路由、生命周期、回顾任务、runtime-manager、设置集成与 client 静态测试
- 术语与 UX：设置页明确区分「本地档案（家）」和「长期记忆（ReMe）」；销毁页把两者拆成独立选择，默认保留记忆
- 安全与一致性加固：转生/销毁期间拒绝其他写接口（409 `LIFECYCLE_BUSY`），销毁前取消并等待当前家运行中的会话；接管非空非 TA 目录需要显式确认；损坏的 `.ta-home` 标记安全改名后重建；销毁与 ReMe 数据目录拒绝与 TA 家重叠；人设写入要求家已存在
- 首次完成设置时如果 TA 家还不是 DSH 工作区，自动注册后打开；侧栏“去找Ta”在未初始化时提示先完成设置
- 修复：TA 家本身被注册为 DSH 工作区后，销毁被误判为“受保护目录”；现在允许销毁有有效 `.ta-home` 标记的当前家，仍拒绝删除包含其他工作区根的目录
- 本机 DSH 安装实测和远程 Web 验收仍待发布前确认

## 0.2.0 — 2026-12-03

- Host 拆分：config、storage、identity、gates、jurisdiction、tools、life、runtime、reme、prompts、im
- `ta_say` 绑定读取与发送拆到 `im/bindings.js` + `im/say.js`
- 最小表情：`ta_sticker`、本地 Pack loader、图片路由、Web 正文内联图片与 tool receipt、飞书 deliverables
- 表情 Pack 路径校验与图片流错误处理
- DSH agent 花销账本：逐轮 usage、价格表、聚合、CSV/JSON、`TA 的家` 花销卡片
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
