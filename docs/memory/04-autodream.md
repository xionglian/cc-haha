# AutoDream — 后台记忆整合

> **AutoDream** 在 `stopHooks` 中与 **extractMemories** 类似 **fire-and-forget**：满足**时间间隔**与**其它会话活动**等条件后，用 **fork 子代理**通读记忆目录（及提示中的转录路径），做**去重、纠偏、压缩 `MEMORY.md` 索引**。代号 **Dream**；与手动 **`/dream` Skill** 不同。  
> **全系阅读顺序**见 [00-reading-guide.md](./00-reading-guide.md)；总览与其它子系统见 [03-implementation.md](./03-implementation.md)。

**导航**：[与邻接系统](#一与邻接系统) · [触发](#二触发条件) · [锁](#三锁文件) · [四阶段](#四整合提示与四阶段) · [Fork](#五与-extractmemories-对比) · [安全](#六安全) · [UI](#七ui) · [配置](#八配置与手动-dream) · [源码](#九源码与遥测)

---

## 一、与邻接系统

| 隐喻 | 实现 |
|------|------|
| 白天随手记 | **extractMemories**：回合末把**本轮对话**中值得保留的内容写成主题 `.md` 并维护 `MEMORY.md` |
| 夜里整理 | **AutoDream**：隔一段时间、在**足够多其它会话**被 touch 后，通盘整理索引与主题文件 |

**不要混淆**：

- **Session Memory**（`session-memory/summary.md`）：**当前会话**内滚动摘要，与 `~/.claude/.../memory/` **不同**。  
- **compact**：压**对话消息**，不整理磁盘 auto-memory。  
- **KAIROS**：新内容可走 **`logs/YYYY/MM/YYYY-MM-DD.md`**；**`getKairosActive()` 为真时 AutoDream 在 `isGateOpen()` 中被禁用**（注释：KAIROS 使用 disk-skill `/dream` 路径）。  

**主入口**：`src/services/autoDream/autoDream.ts`。

---

## 二、触发条件

### 2.1 stopHooks

- `src/query/stopHooks.ts`：**`!isBareMode()`** 且 **`!toolUseContext.agentId`** → `void executeAutoDream(...)`。  
- **不 await**。

### 2.2 `isGateOpen()`（无重 I/O）

全部为真才继续：

| 条件 | 含义 |
|------|------|
| `!getKairosActive()` | KAIROS active 时禁用 AutoDream |
| `!getIsRemoteMode()` | 远程模式不做 |
| `isAutoMemoryEnabled()` | 与 paths 一致 |
| `isAutoDreamEnabled()` | 见 [第八节](#八配置与手动-dream) |

### 2.3 时间与会话

- `readLastConsolidatedAt()`：锁文件 **mtime**；无文件视为 0。  
- `hoursSince >= minHours`；`minHours` 来自 GrowthBook **`tengu_onyx_plover`**，非法则默认 **24**。  
- **`SESSION_SCAN_INTERVAL_MS = 10 分钟`**：时间门控通过后，若可能因会话数不足而 return，避免每 turn 扫转录。  
- `listSessionsTouchedSince(lastAt)`：**mtime > lastAt**，**排除当前会话**；数量需 **`>= minSessions`**（默认 **5**，来自 `tengu_onyx_plover`）。  
- **`tryAcquireConsolidationLock()`**：失败则 return。

---

## 三、锁文件

- 路径：**`join(getAutoMemPath(), '.consolidate-lock')`**  
- 内容：**当前进程 PID**（纯文本）  
- **mtime**：**即**「上次整合锚点」`lastConsolidatedAt`，供时间与会话门控读取  
- **占用判定**：若锁文件 mtime 在 **过去 1 小时（`HOLDER_STALE_MS`）内** 且文件中 PID **`isProcessRunning`** → **视为他进程持有**，`tryAcquireConsolidationLock` 返回 **null**；超时或 PID 不存活则 **回收锁**（重新 `writeFile` PID）  
- **双进程竞争**：两者都写 PID 后 **再读回验证**；若读到的不是自己 PID → **return null**（输掉竞争）  
- 成功：保留锁；**mtime 即为「现在」**  
- 失败 / kill：**`rollbackConsolidationLock(priorMtime)`** — `priorMtime===0` 时 **unlink** 锁文件；否则 **写空正文并 `utimes` 回退 mtime**（避免失败却像已成功整合）  
- **`recordConsolidation()`**：手动 `/dream` **乐观**写锁，**无**完成钩子（best-effort）  

---

## 四、整合提示与四阶段

**`buildConsolidationPrompt`**（`consolidationPrompt.ts`）：

- 标题 **`# Dream: Memory Consolidation`**  
- **`memoryRoot`**、**DIR_EXISTS_GUIDANCE**（与 `memdir.ts` 一致）  
- **`transcriptDir`**：`getProjectDir(getOriginalCwd())` — 要求 **窄 grep**  
- **`extra`（仅自动路径）**：Bash 只读约束 + **待回顾 session id 列表**

| 阶段 | 要点 |
|------|------|
| **Orient** | 列目录；读 `MEMORY.md`；浏览 topic；KAIROS 时看 `logs/` 等最近项 |
| **Gather** | 日更日志 → 与代码矛盾的旧记忆 → **转录 grep** |
| **Consolidate** | 在记忆目录**顶层**写/更新；格式遵循系统提示 auto-memory 段 |
| **Prune** | `MEMORY.md`：**≤200 行**、约 **25KB**；单行索引 ~150 字符 |

---

## 五、与 extractMemories 对比

| 字段 | AutoDream | extractMemories |
|------|-----------|-----------------|
| `canUseTool` | `createAutoMemCanUseTool` | 同左 |
| `skipTranscript` | true | true |
| `querySource` | `auto_dream` | `extract_memories` |
| **`maxTurns`** | **未传** | **5** |
| `onMessage` | Dream 进度 UI | 无 |
| 成功 verb（类） | Improved | Saved（类） |

二者**可同时启用**，由门控决定何时各跑一次。

---

## 六、安全

与 extract 共用 **`createAutoMemCanUseTool`**：Read/Grep/Glob；Bash 仅只读；Edit/Write 仅 **`isAutoMemPath`**。

---

## 七、UI

- **`pillLabel.ts`**：`dream` → **`dreaming`**  
- **`DreamDetailDialog`**：**Shift+Down**、phase、`filesTouched`、kill → abort + rollback  
- **`DreamTask`**：保留最近 **`MAX_TURNS = 30`** 条摘要  

---

## 八、配置与手动 `/dream`

### 8.1 `isAutoDreamEnabled()`（`config.ts`）

- **`settings.autoDreamEnabled` 已定义**：**完全以用户布尔为准**，不读 GrowthBook。  
- **未定义**：仅当 **`tengu_onyx_plover.enabled === true`** 时开。

### 8.2 `getConfig()`（`autoDream.ts`）

从 **`tengu_onyx_plover`** 读 `minHours` / `minSessions`；非法则 **24 / 5**。

### 8.3 `/dream` Skill

- **`feature('KAIROS') || feature('KAIROS_DREAM')`** 注册（`bundled/index.ts`）；默认构建未必包含。

### 8.4 `/memory` 界面

可切换 **`autoDreamEnabled`**（用户级 settings）。

---

## 九、源码与遥测

| 文件 | 职责 |
|------|------|
| `autoDream.ts` | 门控、fork、事件、rollback |
| `config.ts` | `isAutoDreamEnabled` |
| `consolidationPrompt.ts` | 提示正文 |
| `consolidationLock.ts` | 锁、会话列表、`recordConsolidation` |
| `DreamTask/DreamTask.ts`、`DreamDetailDialog.tsx` | UI |
| `stopHooks.ts` | 调用点 |
| `extractMemories.ts` | 共享 `createAutoMemCanUseTool` |

事件：`tengu_auto_dream_fired`、`tengu_auto_dream_completed`、`tengu_auto_dream_failed`。

---

### 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · **04 AutoDream（本文）** · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
