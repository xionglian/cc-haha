# Claude Code 上下文系统 — 文档索引

> 本目录描述 `cc-haha` 中「上下文如何被构建、注入 API、被压缩与观测」的实现。  
> 结论以当前仓库源码为准，避免把上游文档/社区说法直接等同为本仓库行为。

---

## 文档体系（与 `docs/memory` 对齐）

| 顺序 | 文档 | 作用 |
|---|---|---|
| 0 | `index.md`（本文） | 概念地图、术语统一、总导航 |
| 1 | `00-reading-guide.md` | 学习路径与篇间依赖 |
| 2 | `01-usage-guide.md` | 使用视角：`/context`、常见问题、快速定位 |
| 3 | `02-scenarios-and-flows.md` | 端到端链路：消息如何变成 API 请求 |
| 4 | `03-implementation.md` | 源码落点与关键函数索引 |
| 5 | `04-autodream.md` | 与后台整理/记忆子系统的关系边界 |
| 6 | `05-competitive-comparison.md` | 与常见 Agent/RAG 上下文方案的差异 |
| 7 | `06-external-reading.md` | 外部资料映射与误读纠正 |

---

## 单一概念地图

| 概念 | 本仓库定义 | 关键落点 |
|---|---|---|
| 用户上下文 | `claudeMd` + `currentDate` 等，注入到首条 meta user | `src/context.ts`, `src/utils/api.ts` |
| 系统上下文 | `gitStatus`、可选 `cacheBreaker` 等，追加到 system prompt | `src/context.ts`, `src/utils/api.ts` |
| 对话上下文 | 当前消息历史，经 compact/collapse/microcompact 变换后送 API | `src/query.ts` |
| 上下文预算 | token 估算、预警、阻断、自动 compact | `src/query.ts`, `services/compact/*` |
| 可视化 | `/context` 查看 API 视角的上下文占用 | `src/commands/context/*`, `src/utils/analyzeContext.ts` |

---

## 统一约束（跨文档一致）

- `/context` 的统计目标是“尽量逼近模型实际看到的请求”，不是原始 REPL 历史。
- `claudeMd` 与 `system prompt` 是两条注入线：前者走 meta user，后者走 system。
- 记忆系统属于上下文来源之一，但不等于全部上下文。
- 若出现文档冲突，以 `src/context.ts`、`src/query.ts` 与 `src/utils/api.ts` 为最终依据。

---

## 本系列导航

**[index 概览](./index.md)** · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream 关系](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
