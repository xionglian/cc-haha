# 上下文系统与 AutoDream 的关系

## 先说结论

- AutoDream 的主要对象是“磁盘记忆整理”，不是“当前 API 请求上下文拼装”。
- 它会间接影响未来轮次上下文（通过 memory 内容变化），但不直接替代 compact/collapse。

## 边界拆分

| 能力 | 主要对象 | 直接作用时机 |
|---|---|---|
| compact/microcompact/collapse | 会话消息上下文 | 当前轮或下一轮请求前 |
| AutoDream | 磁盘记忆文件（长期） | 后台异步触发 |

## 为什么容易混淆

- 两者都可能让“后续 token 压力降低”，但路径不同：
  - compact 系列：缩短消息历史视图；
  - AutoDream：优化记忆条目结构与质量。

## 排障建议

- 如果是“这一轮就超上下文”，先看 compact/collapse 触发与工具输出体积。
- 如果是“长期提示质量下降或记忆冗余”，再看 AutoDream 与记忆索引结构。

## 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · **04 AutoDream 关系（本文）** · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
