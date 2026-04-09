# 上下文系统 — 外部资料与误读对照

## 如何阅读外部文章

先映射到本仓库三条线：

1. user context（`claudeMd`/日期等）
2. system context（`gitStatus`/动态注入）
3. message context（消息历史 + 压缩策略）

若外部文章没有区分这三条线，默认视为“抽象讲法”，不要直接当实现细节。

## 常见误读

| 外部常见说法 | 在本仓库应如何理解 |
|---|---|
| “上下文就是聊天历史” | 仅覆盖 message context，缺少 user/system 注入 |
| “记忆系统=上下文系统” | 记忆只是一部分来源，且有独立写回链路 |
| “/context 只是在数消息” | 实际会先应用 compact/collapse/microcompact 视图 |
| “压缩后历史就没了” | 逻辑上是 API 视图折叠，不等于物理删除全部记录 |

## 对外分享建议（面向技术分享）

- 先讲“上下文三线模型”，再讲每条线的代码入口。
- 用 `/context` 作为可观测证据，说明为什么这套设计可运维。
- 最后再谈记忆与 AutoDream，避免把因果顺序讲反。

## 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream 关系](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · **06 外部资料（本文）**
