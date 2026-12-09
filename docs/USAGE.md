# 花销与用量

dsh-TA 记录 **DSH 内的 Ta agent 花销**，用于查看累计用量、估算金额，以及按类别拆分。

下面的 `$TA_HOME` 指设置里的 `taHome`；产品不提供默认值，示例是 `~/TA`。

## 计入范围

- 日常聊天（Web / 飞书，`category: chat`）
- 回顾的直调模型调用（`category: maintenance`）
- 自由出门（自动计划或「现在出门」，`category: outing`）
- 普通聊天里调用过 `ta_outing_*` 工具的 turn（turn/end 时记为 `category: outing`）
- 22:45 可查看目录外出（`category: outing`）
- 主动消息 life 会话（`category: heartbeat`）

## 不计入

- ReMe 自己的 `auto_memory` / `auto_dream` LLM 调用
- 飞书、ReMe 等外部服务自身费用
- 账户余额、充值、账单

因此页面上的金额是 **DSH agent 估算**，不是完整账单。

## 使用记录

```text
$TA_HOME/state/usage/
├── 2026-12-04.jsonl
└── pricing.json
```

每轮记录：

- 时间、session、turn
- 类别
- 模型
- input / cache read / cache write / output tokens
- 价格表版本
- 估算 CNY

回顾的同一 run 会发多次模型请求，用 `callId` 区分，不会被当成重复记录合并；没有 `callId` 的记录按 `session:turn` 去重。

## 价格

默认价格表在 `src/host/usage/pricing.js`，单位是 **CNY / 百万 token**，只是估算。

用户可覆盖：

```text
$TA_HOME/state/usage/pricing.json
```

```json
{
  "currency": "CNY",
  "version": "my-prices",
  "models": {
    "deepseek-flash": {
      "input": 1,
      "cacheRead": 0.02,
      "cacheWrite": 1,
      "output": 4
    }
  }
}
```

没有价格的模型只显示 token，不伪造金额；如果全部记录都没有价格，金额显示 `—`。

## 出门预算

出门金额上限复用同一份使用记录，只统计 `category: outing` 的记录：

- `outingBudgetEnabled`：是否启用；
- `outingBudgetPerDayCny`：每天总额上限，默认 `1.00`；
- `outingBudgetPerTripCny`：单次上限，默认 `0.30`；
- 自动出门开始前检查额度，额度为 0 时当天记为 `skipped`；「现在出门」返回 409；
- 自动/「现在出门」创建的内部出门会话运行中按 assistant step 累计，达到单次上限会中止并写一份标记未完成的中止记录；22:45 辖区的内部会话没有实时硬停，turn/end 后按使用记录计入当天；
- 模型没有价格时改用 `outingUnpricedTokenCap`（默认 200000）兜底；
- 回顾（`maintenance`）和心跳（`heartbeat`）不计入出门预算。

页面在 **高级 → 出门 · 探索** 显示今日已用/上限/剩余与本次已用/上限；金额是估算，不是账单。

页面按价格表里的 `currency` 显示（默认 CNY）。

## 查看

打开 **设置 → TA 的家 → 状态**，顶部「花销」卡片显示：

- 累计 tokens
- 估算 CNY
- 轮数
- 按类别汇总

导出：

```text
/api/dsh-ta/usage/export.csv
/api/dsh-ta/usage/export.json
```

## 清零

花销卡片里点 **清零**，再确认一次即可删除本地使用记录：

```text
$TA_HOME/state/usage/*.jsonl
```

只会删除日期命名的使用记录文件，不会删除 `pricing.json`、TA 家、ReMe 记忆、聊天记录或配置。清零不可恢复；正在进行的 turn 结束后仍可能写入新记录。

对应的受认证接口：

```text
POST /api/dsh-ta/usage/reset
{ "confirm": "清零" }
```

## 历史

默认从当前版本开始记账，不自动回填旧会话。旧记录没有完整模型/价格时补算容易失真，后续如有需要再做显式回填工具。

## 隐私

使用记录保存在 `$TA_HOME`，不上传外部；使用接口需要当前 profile 的已认证页面。
