# 上下文系统 — 使用指南

## 你会用到什么

- `/context`：查看当前上下文占用（交互式为彩色网格，非交互式为 Markdown 表格）。
- `/compact`：主动压缩对话上下文，释放窗口。
- 普通对话：系统会自动进行 token 预算检查，并在必要时自动 compact。

## `/context` 读数该怎么理解

- 它会先做与主查询一致的上下文变换：compact 边界、`projectView`（启用时）、`microcompact`。
- 目标是贴近“API 真正看到的内容”，不是原始消息数组。
- 重点看三项：总 token、分类占比、是否已进入高水位区。

## 常见问题

### 为什么我看到历史很多，但 `/context` 不高？

可能已经发生 compact/collapse，模型侧看到的是摘要视图而非完整历史。

### 为什么上下文突然升高？

常见原因：大体积工具结果、附件、长系统提示或新增大量规则文件。

### 如何快速降上下文？

1. 先 `/compact`。  
2. 减少单轮超大工具输出。  
3. 把一次性长材料改为按需读取。

## 与记忆系统的关系

- `memory` 文件可能作为 `claudeMd` 的一部分进入用户上下文，但它只是上下文来源之一。
- 记忆的写回策略见 `docs/memory`；本目录关注“读入后如何参与预算与请求”。

## 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · **01 使用指南（本文）** · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream 关系](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
