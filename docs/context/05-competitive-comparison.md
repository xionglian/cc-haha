# 上下文系统 — 竞品对比

## 对比维度

| 维度 | `cc-haha`（本仓库） | 常见方案 |
|---|---|---|
| 注入结构 | 明确分 user context / system context / message context | 常被折叠成单一 prompt 概念 |
| 可观测性 | 内置 `/context`，含分类统计与可视化 | 常需外部 tracing 或手写统计 |
| 压缩策略 | compact + microcompact +（可选）collapse 组合 | 多为单一 summarize 或裁剪 |
| 记忆关系 | 记忆是上下文来源之一，且与会话上下文分层 | 常把“记忆=上下文”混写 |

## 优势

- 可解释性强：能看到“上下文来自哪里、占了多少、为什么变大”。
- 工程分层清晰：构建、注入、预算、压缩、可视化各有独立落点。

## 代价

- 概念较多，初学者可能把 memory、session、context 三者混淆。
- 需要严格保持命令视图（`/context`）与查询真实链路的一致性。

## 选型建议

- 如果你要做“可审计的上下文工程”，本仓库这套分层更适合长期维护。
- 如果只是轻量问答机器人，单层 prompt + 简单截断可能更低成本。

## 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream 关系](./04-autodream.md) · **05 竞品对比（本文）** · [06 外部资料](./06-external-reading.md)
