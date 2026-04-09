# 上下文系统 — 实现原理（源码索引）

## 1. 核心入口

- `src/context.ts`
  - `getUserContext()`：构造 `claudeMd` / `currentDate`
  - `getSystemContext()`：构造 `gitStatus` / `cacheBreaker`
- `src/query.ts`
  - `queryLoop()`：上下文变换、预算控制、调用 API 的主循环
- `src/utils/api.ts`
  - `prependUserContext()` / `appendSystemContext()`：注入落点

## 2. `/context` 命令实现

- `src/commands/context/index.ts`：交互式与非交互式入口切分。
- `src/commands/context/context.tsx`：彩色网格视图，复用 pre-API 变换。
- `src/commands/context/context-noninteractive.ts`：Markdown 报表输出。
- `src/utils/analyzeContext.ts`：分类统计与 token 分解。

## 3. 变换顺序（实现侧）

1. `getMessagesAfterCompactBoundary`
2. （可选）`projectView`（`CONTEXT_COLLAPSE`）
3. `microcompactMessages`
4. `prependUserContext`
5. `appendSystemContext`
6. `callModel`

该顺序是本文档中“实际 API 视角”的统一依据。

## 4. 缓存与门控

- `getUserContext` / `getSystemContext` 使用 memoize 缓存。
- 修改 system 注入时会清缓存，避免旧内容污染后续轮次。
- 多处能力受 feature gate/env 控制（如 `CONTEXT_COLLAPSE`、`CLAUDE_CODE_DISABLE_CLAUDE_MDS`）。

## 5. 实务建议

- 改上下文逻辑时，优先保持 `/context` 与 `queryLoop` 的变换一致。
- 新增注入字段时，明确它属于 user 线还是 system 线，避免双写。
- 任何“上下文统计不准”问题，先检查是否遗漏 compact/collapse 视图转换。

## 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · **03 实现原理（本文）** · [04 AutoDream 关系](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
