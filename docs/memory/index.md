# Claude Code 记忆与上下文 — 文档索引

> 本目录说明 **cc-haha** 仓库里与「跨会话知识、说明文件、会话内状态、压缩与后台整理」相关的**行为与实现**。产品行为以**你本地检出的源码**为准；与官方产品文档的差异会在下文明示。
>
> **第一次读？** 打开 **[00 · 学习路径](./00-reading-guide.md)**。要在**一处**建立「进模型、落盘、易混概念」的完整心智模型，读下方 **[统一梳理](#统一梳理读入写回与易混对照)**；要**按能力查源码入口**，用 **[单一概念地图](#单一概念地图)** 表。

---

## 文档体系（8 个页面，2 个入口）

| 顺序（建议） | 文档 | 读者 | 层级 | 内容 |
|-------------|------|------|------|------|
| 0 | **本页 index** | 所有人 | **地图** | 概念地图、**统一梳理**（读入/写回/易混，全系唯一详述）、社区用语、外部链接 |
| 1 | [00-reading-guide.md](./00-reading-guide.md) | 所有人 | **路径** | 学习梯度、三条路径、篇间依赖；**不重复**概念表 |
| 2 | [01-usage-guide.md](./01-usage-guide.md) | 使用者 | **使用** | 路径、命令、环境变量、开关、生命周期、速查 |
| 3 | [02-scenarios-and-flows.md](./02-scenarios-and-flows.md) | 使用者 / 开发者 | **流程** | **时钟、`queryLoop`、第三节 3.7 API 落点**；概念定义见 **本页统一梳理** |
| 4 | [03-implementation.md](./03-implementation.md) | 开发者 | **源码** | 按 `src/` 文件：门控、常量、安全、同步、遥测 |
| 5 | [04-autodream.md](./04-autodream.md) | 使用者 / 开发者 | **子系统** | AutoDream 专篇；与 extract、KAIROS 关系 |
| 6 | [05-competitive-comparison.md](./05-competitive-comparison.md) | 架构 / 选型 | **定位** | 与网页 Claude、Cursor、RAG 等对比与选型建议 |
| 7 | [06-external-reading.md](./06-external-reading.md) | 延伸阅读 | **对照** | 社区文章如何读、误读表、参考文献 |

**文件名说明**：**01～06** 与渐进阅读顺序一致；**00** 为读前导读。**顺序列**即推荐阅读顺序。

### 篇间关系（简图）

```text
        index（概念地图）────── 06（二手文章：常回 index/03 核对）
              │
    ┌─────────┴─────────┐
    ▼                   ▼
   01                  02
 使用                 端到端
    │                   │
    └─────────┬─────────┘
              ▼
             03（实现字典）
         ┌────┴────┐
         ▼         ▼
        04        05
   AutoDream   竞品定位
```

- **02 ↔ 03**：02 讲 **链路与设计意图**；03 讲 **文件与门控全集**。  
- **04**：03 正文中有 AutoDream 索引；要 **产品级说明与阶段拆解** 读 04。

---

## 推荐阅读顺序（按目标）

### 目标：尽快上手使用

1. **本页** — **单一概念地图** + **统一梳理**  
2. [01-usage-guide.md](./01-usage-guide.md)  
3. 需要「时间线与调用顺序」→ [02-scenarios-and-flows.md](./02-scenarios-and-flows.md)  

### 目标：改代码或深度排障

1. [00-reading-guide.md](./00-reading-guide.md) — 确认路径  
2. **本页「统一梳理」** — 读入/写回/易混 **一次建立**；再读 [02-scenarios-and-flows.md](./02-scenarios-and-flows.md) — **一点五节（主链路）** 与 **第三节 3.7（API 落点）**  
3. [03-implementation.md](./03-implementation.md)  
4. 动 AutoDream → [04-autodream.md](./04-autodream.md)  

### 目标：做选型或写对外文章

1. **本页** + [05-competitive-comparison.md](./05-competitive-comparison.md)（若还不熟本实现，先补 [02](./02-scenarios-and-flows.md) / [03](./03-implementation.md)）  
2. 引用社区说法 → [06-external-reading.md](./06-external-reading.md)  
3. 核对事实 → [03-implementation.md](./03-implementation.md)  

---

## 单一概念地图：能力 × 落点 × 源码 {#单一概念地图}

下面用**一张表**统一描述「记忆里到底有什么、存在哪、代码从哪进」，取代旧文档里并存的「六层」「三层」「六分法」等多套说法。那些称呼可作为**阅读社区文章时的映射**；**边界以本表与统一梳理为准**。

| 能力 | 用户可见形态 | 主要源码入口（相对 `src/`） |
|------|----------------|------------------------------|
| **说明文件（人写）** | `CLAUDE.md`、`.claude/rules/*.md`、`CLAUDE.local.md`、托管策略等 | `utils/claudemd.ts` |
| **自动记忆（模型写，跨会话）** | `{getMemoryBaseDir()}/projects/<键>/memory/`（默认基目录多为 `~/.claude`，可被 `CLAUDE_CODE_REMOTE_MEMORY_DIR` 等覆盖）、`MEMORY.md` + 主题 `.md` | `memdir/*`、`utils/claudemd.ts`（聚合）、`services/extractMemories/` |
| **团队记忆** | 自动记忆目录下的 `team/`（`getTeamMemPath()`）、`team/MEMORY.md`、同步 | `memdir/teamMemPaths.ts`、`services/teamMemorySync/` |
| **子代理记忆** | **user**：`{getMemoryBaseDir()}/agent-memory/<类型>/`；**project**：`<cwd>/.claude/agent-memory/<类型>/`；**local**：`<cwd>/.claude/agent-memory-local/<类型>/`（CCR 挂载时另有 `…/projects/<键>/agent-memory-local/`） | `tools/AgentTool/agentMemory.ts` |
| **当前对话** | TUI 中的消息列表 | **内存里**的会话（`state.messages` 等，`query.ts` / REPL）；**不是**磁盘目录 **`…/memory/`**（那是「自动记忆」那行） |
| **会话转录** | 项目目录下按会话的 JSONL | `getProjectDir` 等；`memoryFileDetection` 识别 |
| **Session Memory** | `{projectDir}/{sessionId}/session-memory/summary.md`（**会话内**，非 auto-memory；`getSessionMemoryPath`） | `services/SessionMemory/`、`utils/permissions/filesystem.ts` |
| **对话压缩** | `/compact`、`autoCompact`、`microcompact` | `services/compact/`、`commands/compact/` |
| **后台整理磁盘记忆** | AutoDream；手动 `/dream`（受功能开关约束） | `services/autoDream/`、`query/stopHooks.ts` |
| **按需挂载主题全文** | 侧路模型从 manifest 选题 → 附件进对话 | `memdir/findRelevantMemories.ts`、`utils/attachments.ts` |
| **离开/子代理摘要** | Away 卡片、Agent 摘要 | `services/awaySummary.ts`、`services/AgentSummary/` |

**`src/memdir` 边界**：实现 **auto-memory（及 team 子目录）** 的路径、提示片段、扫描、侧路选择、新鲜度等；**不**实现 CLAUDE.md 发现、Session Memory 正文、compact、完整上下文拼装 —— 那些在上表其它入口。

**与官方文档用语对齐**：[Anthropic · Memory](https://docs.anthropic.com/en/docs/claude-code/memory) 通常强调两轨：**你写的 CLAUDE.md** 与 **Auto memory**。本仓库在上表中还实现了 Session Memory、压缩、AutoDream、团队/子代理记忆等；官方页面未必逐项展开。

---

## 统一梳理：读入、写回与易混对照

> **全系约定**：与「记忆如何进模型、如何落盘、概念彼此区别」相关的**完整叙述只在本节维护**。[01](./01-usage-guide.md) 侧重路径与开关；[02](./02-scenarios-and-flows.md) 侧重时钟与 `queryLoop` 时间线；[06](./06-external-reading.md) 侧重社区误读。**若与其它篇冲突，以本节与检出的 `src/` 为准。**

**建议阅读顺序**（本节内部）：

1. **[读入、规则线与 system[]](#读入规则线system与材料线meta-user)**：`system` 的**静/动与缓存分界**与 **memory 规则线**一并理解；对照 **材料线 `# claudeMd`** 与 `MEMORY.md` 分界。  
2. **[材料管道与磁盘总表](#材料管道与磁盘总表)**：`getMemoryFiles` 的真实含义、为何包含 auto-memory **入口**、各来源是否进列表、默认落到 API 何处。  
3. **[写回与读入增强](#写回磁盘四条与读入增强不写盘)**：四条落盘路径、`tengu_moth_copse`、附件侧路。  
4. **[易混对照](#易混概念对照)** 与 **[社区「三层」映射](#社区三层记忆叙事与本仓库)**。  

---

### 读入：规则线、材料线，与 system[] 静/动及缓存分界 {#读入规则线system与材料线meta-user}

<a id="system静态段动态段与-prompt-缓存分界"></a>

主会话里与「长期记忆相关」的读入是 **两条并行线**；**规则线**在 **`system[]`** 里，且在默认实现中落在 **`getSystemPrompt()` 切分后的动态段**（与 **静态段**、可选 **`__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__`** 同一套拼装与 `splitSysPromptPrefix` 故事）。下面先 **对照表**，再 **一例**串起静/动、memory 节与 `# claudeMd`。

| 线 | 构建位置 | 进入 API 的位置 | 在默认 `system[]` 划分中的位置 | 内容性质 |
|----|----------|-----------------|--------------------------------|----------|
| **规则线** | `systemPromptSection('memory', () => loadMemoryPrompt())` 等 | **`system[]`** 的 **memory 一节** | **动态段**（`resolveSystemPromptSections` 产出，与 `session_guidance`、`language` 等并列） | **怎么用记忆**：目录、说明 `MEMORY.md` 为索引、四种 `type`、如何写盘等。**不把**索引行正文、**不把**主题 `.md` 全文塞进本节。 |
| **材料线** | `getUserContext` → `getClaudeMds(...)` → **`prependUserContext`** | **`messages[]` 最前** meta **`user`** 的 **`# claudeMd`** | **不在** `system[]` | **已读盘正文**：`CLAUDE.md`、rules、**`MEMORY.md` 索引（截断后）** 等。 |

**`MEMORY.md` 分界（主会话）**：`loadMemoryPrompt()`（auto-only）→ **`buildMemoryLines(...).join('\n')`**（`src/memdir/memdir.ts`）**只含行为说明**；**`- [Title](file.md)` 索引行**由 **`getClaudeMds`** 进 **`# claudeMd`**。子代理 **`buildMemoryPrompt()`** 才把 **`## MEMORY.md` + 正文** 放进**该子代理自己的** `system`。

**`system[]` 三段式**（`getSystemPrompt()` → `string[]`，`src/constants/prompts.ts`）：

| 段 | 位置 | 典型内容（随版本略变） |
|----|------|-------------------------|
| **静态段** | 分界符**之前** | intro、工具说明、语气与 output efficiency 等 |
| **分界符** | 静、动之间（**仅当** `shouldUseGlobalCacheScope()`） | **`__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__`** — 供 **API 分块 / `cacheScope`**，非用户说明文 |
| **动态段** | 分界符**之后** | **`memory`（`loadMemoryPrompt`）**、`session_guidance`、`env_info_simple`、`language`、`scratchpad`、部分 MCP 等；**`mcp_instructions`** 等可 **uncached** 每轮重算 |

**分界与 API**：`shouldUseGlobalCacheScope()` 见 `src/utils/betas.ts`（**当前**：**`firstParty`** 且未 **`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`**）。**`splitSysPromptPrefix`**（`src/utils/api.ts`）按有无分界符分配 **`cacheScope`**；**MCP tools** 且 **`skipGlobalCacheForSystemPrompt`** 时会**丢弃**分界符并改用另一套分块（见该文件顶部注释）。

**`gitStatus` 等**：**`appendSystemContext`** 在 **`getSystemPrompt` 整个数组末尾**追加 **一条**拼接串（`query.ts` → `api.ts`）。有分界符时该条在分界符**之后**，与 **动态段同侧**参与缓存分块；**仍不是** `# claudeMd`。

**例外路径**：**`CLAUDE_CODE_SIMPLE=1`** 或 **simple-proactive** 等 **`prompts.ts` 早期 `return`**：**扁平** `string[]`，**无**静/动分界，可仍含 **`loadMemoryPrompt()`**。

#### 一例读懂：同一次 `callModel` 里 system 与材料线怎样配合

**同一条示意**串起：**静态段 → 可选分界符 → 动态段（内嵌 memory 规则线节选）→ `appendSystemContext`**，以及 **首条 meta user 的 `# claudeMd`**。真实 `buildMemoryLines` 还含 **`TYPES_SECTION_INDIVIDUAL`** 等长段（`src/memdir/memoryTypes.ts`）；**`tengu_moth_copse`** 时「How to save」可为 **无 Step 2**（`skipIndex`）。字段名、块数、`cacheScope` 以客户端为准。

```text
【system — 逻辑顺序示意】

〈静态段〉
  … intro / tools / tone …（多节，略）

〈仅当 shouldUseGlobalCacheScope〉
  __SYSTEM_PROMPT_DYNAMIC_BOUNDARY__

〈动态段〉
  … session_guidance … env … language …
  ┌─ memory 节（规则线 = loadMemoryPrompt / buildMemoryLines，节选）────────
  │ # auto memory
  │ You have a persistent, file-based memory system at `…/memory/`.
  │ This directory already exists — write to it directly with the Write tool …
  │ … ## Types of memory … ## What NOT to save …（略）
  │ ## How to save memories
  │ **Step 2** — … `MEMORY.md` is an index … `- [Title](file.md) — hook` …
  │ Never write memory content directly into `MEMORY.md`.
  │ … ## When to access … *ignore* memory → proceed as if MEMORY.md were empty …
  └────────────────────────────────────────────────────────────────────────
  … scratchpad / MCP …

〈appendSystemContext 追加的一条〉
  gitStatus: Current branch: main …

【messages[0] — meta user，prependUserContext】

<system-reminder>
As you answer the user's questions, you can use the following context:
# claudeMd
Codebase and user instructions are shown below. …
Contents of …/MEMORY.md (user's auto-memory, persists across conversations):

- [Auth notes](feedback_auth.md) — OAuth quirks we hit in prod
- [Runbook](reference_ops.md) — link to oncall dashboard

# currentDate
Today's date is 2026-04-07.

IMPORTANT: this context may or may not be relevant to your tasks. …
</system-reminder>
```

**从这例要带走的三点**：（1）**规则线**在 **`system`·动态段·memory 节**，教「索引怎么维护、何时用记忆」；（2）**索引里那一行行链接**在 **`# claudeMd`**，与静/动分界无关；（3）**`gitStatus`** 在 **`system` 末尾**，不是材料线。

**材料线调用链**（`getMemoryFiles` 带 memo；缓存失效见 [02 · 七](./02-scenarios-and-flows.md#七缓存场景对照与运行边界)）：

```text
getUserContext()
  → getClaudeMds(filterInjectedMemoryFiles(await getMemoryFiles()))
       → getMemoryFiles()           // 构建 MemoryFileInfo[]（见下节「材料管道」）
       → filterInjectedMemoryFiles   // tengu_moth_copse 时可剔除 AutoMem/TeamMem
       → getClaudeMds               // 拼接为一大段 Markdown + 固定前缀
  → { claudeMd?, currentDate, … } → prependUserContext → messages 最前
```

**源码锚点**：`systemPromptSection('memory', …)`、`resolveSystemPromptSections`（`prompts.ts`）；`loadMemoryPrompt` / `buildMemoryLines`（`memdir/memdir.ts`）；`shouldUseGlobalCacheScope`（`betas.ts`）；`splitSysPromptPrefix`（`api.ts`）；`getUserContext`（`context.ts`）；`prependUserContext`、`appendSystemContext`（`api.ts`）；`callModel`（`query.ts`）。**`NODE_ENV === 'test'`** 时 `prependUserContext` 短路。

**与公开文章的对照**：[How Claude Code memory really works](https://db0.ai/blog/how-claude-code-memory-works) 中 **「`MEMORY.md` 每会话加载」** 对应上例 **`# claudeMd`**；**「如何用 auto-memory」** 对应 **`system` 动态段里的 memory 节**。笼统说「memory 进了 system」易漏掉 **索引正文在 meta user**。更多误读见 [06 · 四](./06-external-reading.md#四中文社区常见误读速查)、[6.3](./06-external-reading.md#63-博客常见不精确之处)。

---

### 材料管道：getMemoryFiles、auto-memory 与磁盘到 API 总表 {#材料管道与磁盘总表}

本节只谈 **主会话**（`query.ts` → `getUserContext` / `getSystemPrompt`）。**子代理**常用 **`buildMemoryPrompt()`** 把说明 + 该代理目录 **`MEMORY.md`** 放进**子代理自己的 `system`**，**不**走 **`getClaudeMds`**。**Session Memory** 的 **`summary.md`** **不经** `getMemoryFiles`。

#### `getMemoryFiles` 是什么、不是什么

- **是**：异步、memoized，产出 **`MemoryFileInfo[]`**，供 **`getClaudeMds`** 拼成 **一大段 Markdown**（前缀 **`MEMORY_INSTRUCTION_PROMPT`**），进入 **`userContext.claudeMd`** → **`prependUserContext`** → **`# claudeMd`**（材料线）。实现：`src/utils/claudemd.ts`。  
- **不是**：**不会** `readdir` 扫 `memory/` 下**所有**主题 `*.md`；主题文件靠 **Read**、**`findRelevantMemories`** / **`relevant_memories`** 等（见总表末行）。  
- **钩子**：`AutoMem` / `TeamMem` **不**算 Instructions 类 — **不触发** `InstructionsLoaded`（与 CLAUDE.md/rules 区分，见同文件注释）。**文件头 1–4 条注释**只列 Managed/User/Project/Local，**未写** Auto/Team；**以 `getMemoryFiles` 函数体为准**（目录 walk **之后**再 `push` 入口）。

#### 为何 auto-memory 也会出现在 `getMemoryFiles` 列表里

**刻意设计**：主会话 **`loadMemoryPrompt()`** 不把 **`MEMORY.md` 正文**放进 `system`；索引要给模型看，就与 CLAUDE.md 一样走 **`getClaudeMds`**，因此必须先进入 **`getMemoryFiles`**。

**源码**：在 Managed → User → **自根到 cwd 的 Project/Local walk** → **`--add-dir`** 之后，若 **`isAutoMemoryEnabled()`**，则 **`safelyReadMemoryFileAsync(getAutoMemEntrypoint(), 'AutoMem')`** 并 **`result.push`**（`claudemd.ts` 约 **980–991** 行）。**仅入口路径**（一般为 **`MEMORY.md`**），非目录内任意文件名。团队入口在 **`feature('TEAMMEM') && teamMemPaths!.isTeamMemoryEnabled()`** 时 **`getTeamMemEntrypoint()`** 推入列表（约 **994–1007** 行）。**`AutoMem` / `TeamMem`** 在 **`parseMemoryFileContent`** 中经 **`truncateEntrypointContent`**。**`getClaudeMds`** 对 Team 内容外包 **`<team-memory-content>`**。

**`tengu_moth_copse`**：`context.ts` 在 **`getClaudeMds`** 前调用 **`filterInjectedMemoryFiles`**——为真时从列表中 **移除** `AutoMem` / `TeamMem`，索引改由附件等路径承接（与下节「读入增强」一致）。

#### 总表：来源 → 是否进 `getMemoryFiles` → 默认 API 落点

| 磁盘/来源 | 是否进入 `getMemoryFiles` 的列表 | `MemoryFileInfo.type` / 处理要点 | 默认出现在 API 的哪里 |
|-----------|----------------------------------|----------------------------------|------------------------|
| **托管** `CLAUDE.md`、托管 `.claude/rules/*.md`（**无 globs**） | 是（**最先**） | `Managed`；`processMemoryFile` / `processMdRules` | **`# claudeMd`** |
| **`~/.claude/CLAUDE.md`**、**`~/.claude/rules` 无 globs** | 是；需 **`userSettings`** | `User` | **`# claudeMd`** |
| **自根 → cwd** 每层 **`CLAUDE.md`**、**`.claude/CLAUDE.md`**、**`.claude/rules` 无 globs** | 是；需 **`projectSettings`**；嵌套 worktree 可 **skip** 主仓侧与 worktree 重复的 Project 检入文件（**`CLAUDE.local.md` 仍加载**） | `Project` | **`# claudeMd`** |
| 同上 **`CLAUDE.local.md`** | 是；需 **`localSettings`** | `Local` | **`# claudeMd`** |
| **`--add-dir`** 下 `CLAUDE.md`、`.claude/CLAUDE.md`、`.claude/rules` | 是；需 **`CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`** | `Project` | **`# claudeMd`** |
| **auto-memory 入口**（**`getAutoMemEntrypoint()`**） | **是**（walk **之后**）；需 **`isAutoMemoryEnabled()`** | **`AutoMem`**；**`truncateEntrypointContent`** | **`# claudeMd`**；**`tengu_moth_copse`** 时 **`filterInjectedMemoryFiles` 剔除** |
| **团队入口**（**`getTeamMemEntrypoint()`** → `…/memory/team/MEMORY.md`） | 是；需编译期 **`feature('TEAMMEM')`** 且运行时 **`isTeamMemoryEnabled()`**（依赖 auto-memory 与 GrowthBook **`tengu_herring_clock`**） | **`TeamMem`**；**`<team-memory-content>`** | **`# claudeMd`**；**`tengu_moth_copse`** 时 **同上剔除** |
| **带 paths/globs 的条件 rules** | **否**（开场 eager **不**进总列表） | — | **`attachments.ts`** **嵌套** |
| **`memory/` 下主题 `*.md`（非入口）** | **否** | — | **Read** 等 **`tool_result`**；**`tengu_moth_copse`** 时还可 **`relevant_memories`** |
| **`loadMemoryPrompt()`** 文本 | **否** | — | **`system`·memory 段**（auto-memory 全关时可无） |
| **`currentDate`** | **否** | — | 首条 meta **`user`**（与 `claudeMd` 同条，不同 `#` 段） |
| **`gitStatus` 等** | **否** | — | **`system` 末段**（**`appendSystemContext`**） |

**其它开关**：**`tengu_paper_halyard`** 为真时 **`getClaudeMds`** 内跳过 **Project / Local**。**`CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`** 或 **`--bare` 且无 add-dir** 时 **`claudeMd` 整条不生成**，**`loadMemoryPrompt()` 仍可能**在 `system` 里描述机制。**`MAX_MEMORY_CHARACTER_COUNT`**（约 40000）用于 **doctor/状态提示**，**不**自动删注入条目。

---

### 写回磁盘（四条）与读入增强（不写盘） {#写回磁盘四条与读入增强不写盘}

**四条落盘路径**（彼此独立）：

```text
① 主会话 Write/Edit → auto-memory（路径 A；可能使回合末 extract 跳过）
② 回合末 handleStopHooks → executeExtractMemories（路径 B，fork 子代理）
③ 后台 handleStopHooks → executeAutoDream（门控紧；产品说明 [04](./04-autodream.md)）
④ **`registerPostSamplingHook`**（`services/SessionMemory/sessionMemory.ts`）→ `{projectDir}/{sessionId}/session-memory/summary.md`（Session Memory，非 `memory/`）。同文件另有 **`manuallyExtractSessionMemory`**（注释写明原拟用于 `/summary`）；**`src/commands/summary` 当前为禁用 stub**，不应指望通过该命令落盘。
```

**读入增强（不写盘）**：**`tengu_moth_copse === true`**（且 `isAutoMemoryEnabled()` 等）才可能 **`startRelevantMemoryPrefetch`** → 有 **tool** 的迭代末尾 **consume** → **`relevant_memories`** 附件；**默认构建常不启用**。同一开关还联动 **`loadMemoryPrompt` 文案**（`skipIndex`）与 **`filterInjectedMemoryFiles`** —— 排障时**拆成三件事**想，勿混为一谈。

**侧路预取附加限制**（`attachments.ts`）：用户末条消息**须含空白**（纯单词不预取）；本会话已挂载相关记忆附件 **累计 ≥ 60KB** 则不再预取；单文件附件约 **200 行 + 4096 字节**；侧路模型 **`max_tokens: 256`**，输出 JSON **`selected_memories`**。

**没有 `# claudeMd`**：`CLAUDE_CODE_DISABLE_CLAUDE_MDS`，或 **`--bare` 且**无额外 add-dir。

---

### 易混概念对照 {#易混概念对照}

| A | B | 区分要点 |
|---|---|----------|
| **System memory 段** | **`# claudeMd`** | 规则/机制 vs 已加载文件正文 |
| **`session-memory/summary.md`** | **`memory/*.md`（跨会话）** | 本会话摘要（Away/compact）vs 项目长期笔记 |
| **postSampling → Session Memory** | **回合末 extract** | assistant 流结束、**尚无** `tool_result` 时写摘要 vs **无后续 tool** 时收尾提炼写 auto-memory |
| **`relevant_memories` 预取** | **extract** | 本回合、**有 tool** 才可能注入附件 vs 回合末后台 fork |
| **compact / microcompact** | **AutoDream** | 缩短 **messages** 窗口 vs 整理 **磁盘** 主题文件与索引 |
| **compact** | **Session Memory 文件** | 对话折叠 vs 滚动摘要文件（可配合 SM compaction） |

**会话内约束**：用户明确要求忽略记忆时，模型**当作 `MEMORY.md` 为空**，**不删除**磁盘文件。

---

### 社区「三层记忆」叙事与本仓库 {#社区三层记忆叙事与本仓库}

多篇泄漏/架构文用「三层」概括 — **不是三个磁盘目录名**：

| 叙事层 | 常见说法 | 本仓库落点 |
|--------|----------|------------|
| 1 | 轻量 **`MEMORY.md` 索引** | **`# claudeMd`** 注入；`truncateEntrypointContent`（memdir 常量 + claudemd 聚合） |
| 2 | 主题 `.md` 按需 | **`tengu_moth_copse`** 时 `startRelevantMemoryPrefetch` → `findRelevantMemories` → 附件（memdir 选题；attachments/query 调用） |
| 3 | 会话内 + 窗口满时压缩 | **`services/compact`**、Session Memory compaction（**不在** `memdir` 语义内） |

**第 2 层在默认构建里未必启用**。其它社区分法：**「两轨」**≈ 说明文件 vs auto-memory（与官方一致）；**「六块 / 工作记忆」**可拆成 **单一概念地图** 表中的多行，代码里**没有**名为「工作记忆」的单一模块。

---

## 延伸阅读与其他资源

阅读第三方文章时：**机制与映射**以 **[统一梳理](#统一梳理读入写回与易混对照)** 与 **[单一概念地图](#单一概念地图)** 为准；**常见误读句**见 [06-external-reading.md](./06-external-reading.md)。

### 配图（若仓库中已提交）

| 文件 | 说明 |
|------|------|
| `01-memory-overview.png` … `04-memory-lifecycle.png` | 使用与生命周期 |
| `05-architecture-overview.png` … `10-agent-memory.png` | 实现与代理记忆 |
| `11-autodream-overview.png` … `13-autodream-phases.png` | AutoDream |

### 外部链接

- [Claude Code Memory（官方）](https://docs.anthropic.com/en/docs/claude-code/memory)  
- [Claude Code Memory（官方中文）](https://docs.anthropic.com/zh-CN/docs/claude-code/memory)  
- 记忆相关源码目录：[src/memdir](https://github.com/NanmiCoder/cc-haha/tree/main/src/memdir)（路径以你的 fork 为准）

### 本系列导航

**[本页概览](./index.md)** · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
