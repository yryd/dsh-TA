# Changelog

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
