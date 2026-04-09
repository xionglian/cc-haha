# 上下文系统 — 场景与端到端流程

## 一次主回合的上下文链路

```text
用户输入
  -> queryLoop 取消息视图（compact boundary 之后）
  -> 可选 collapse/projectView
  -> microcompact
  -> prependUserContext(userContext)
  -> appendSystemContext(systemPrompt, systemContext)
  -> callModel
  -> 工具执行/附件回流
  -> 下一轮
```

## 两条注入线（必须区分）

- 用户线：`getUserContext()` 产出 `claudeMd` 与 `currentDate`，通过 `prependUserContext` 进入首条 meta user。
- 系统线：`getSystemContext()` 产出 `gitStatus`（可选 `cacheBreaker`），通过 `appendSystemContext` 追加到 system prompt。

## 三个典型场景

### 场景 A：普通多轮工具调用

- 消息会在每轮追加 tool use / tool result。
- 上下文随轮次增长，最终触发 auto compact 或手动 compact。

### 场景 B：长会话后压缩

- `getMessagesAfterCompactBoundary` 只保留边界后的视图参与后续计数。
- 这解释了“历史很长但当前 token 并非线性增长”。

### 场景 C：查看 `/context`

- 不是直接统计原始消息，而是复用 query 前的关键变换，展示更接近 API 请求的占用。

## 关键结论

- “上下文大”不只由聊天文本导致，工具结果与附件常是主因。
- `claudeMd` 关闭（如 bare 且无 add-dir）会显著影响注入规模。
- 上下文问题排查要同时看：消息长度、system 规模、工具回流体积。

## 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · **02 场景与流程（本文）** · [03 实现原理](./03-implementation.md) · [04 AutoDream 关系](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
