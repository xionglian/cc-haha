# 记忆与上下文 — 使用指南

> 面向 **cc-haha** 使用者：说明各机制**路径在哪、如何开关、何时写盘**。**记忆如何进模型、磁盘→API 总表、易混概念、moth_copse** 等 **只**在 [index.md · 统一梳理](./index.md#统一梳理读入写回与易混对照) 详述；本页 **不重复**。[概念地图](./index.md)、[阅读顺序](./00-reading-guide.md)；**`queryLoop` 时间线**见 [02](./02-scenarios-and-flows.md)；实现见 [03](./03-implementation.md)。

**导航**：[CLAUDE.md](#一说明文件-claudemd-体系) · [自动记忆](#二自动记忆-auto-memory) · [团队与子代理](#三团队记忆与子代理记忆) · [会话与压缩](#四会话-session-memory-与压缩) · [写入](#五何时写入磁盘记忆) · [与统一梳理的衔接](#六与-index-统一梳理的衔接) · [路径与开关](#七路径环境变量与开关) · [管理](#八管理与编辑) · [生命周期](#九生命周期简图) · [速查](#十快速参考)

---

## 一、说明文件（CLAUDE.md 体系）

### 1.1 加载顺序（摘要）

`src/utils/claudemd.ts` 文件头注释中的顺序：

1. Managed（如组织级托管说明）  
2. User — `~/.claude/CLAUDE.md`  
3. Project — 自当前目录向上：`CLAUDE.md`、`.claude/CLAUDE.md`、`.claude/rules/*.md`  
4. Local — 各层 `CLAUDE.local.md`  

**越靠近当前工作目录、越晚加载的片段，在拼接结果里越靠后**，模型往往更重视。

**嵌套 worktree**：若当前目录在「主仓里的 worktree」内，向上遍历时可能同时经过主仓与 worktree 根；实现会**跳过**主仓工作树中、与 worktree 内已检出内容重复的 **Project** 级 `CLAUDE.md`/rules，减少重复注入；**`CLAUDE.local.md` 仍会加载**（见 `claudemd.ts` 注释及 issue #29599）。

### 1.2 `@` 引用

说明类 Markdown 中可用 **`@路径`** 拉入额外文本（相对路径、`~/`、`/`）。循环引用会被阻止；缺失文件可静默跳过。递归 `@` 的深度上限以 [官方 Memory 页](https://docs.anthropic.com/en/docs/claude-code/memory) 为准。

### 1.3 与 auto-memory 分工

| 更适合放在… | 场景 |
|-------------|------|
| `CLAUDE.md` / rules | 团队共识、稳定规范、可审查的约定 |
| `memory/` 主题文件 | 对话里才出现、难以从仓库直接推断的偏好与事实 |

### 1.4 `/memory` 命令

TUI 中 **`/memory`** 可打开选择器，跳转到用户/项目说明、自动记忆目录、（若开启）团队记忆、子代理记忆目录等，并用 `$VISUAL` / `$EDITOR` 编辑。界面中常可切换 auto-memory、AutoDream 等开关（写入用户级 `settings.json`，以实际 UI 为准）。

---

## 二、自动记忆（auto-memory）

### 2.1 目录与项目键

```text
~/.claude/projects/<项目路径规范化键>/memory/
├── MEMORY.md          ← 索引（有行数/字节上限）
├── *.md               ← 主题记忆（YAML frontmatter + 正文）
└── team/              ← 团队记忆（TEAMMEM 开启时）
    ├── MEMORY.md
    └── ...
```

`<项目路径规范化键>` 与 **Git canonical root** 关联：**同一仓库多个 worktree 共用**同一 auto-memory 目录（见 `memdir/paths.ts` 注释）。

### 2.2 `MEMORY.md` 索引

- 设计为**一行一条指针**指向主题文件；提示里建议单行约 **150 字符**量级（与 `buildMemoryLines` 文案一致）。  
- **硬限制**：最多约 **200 行**且约 **25KB**；超出则截断并附警告（`truncateEntrypointContent`）。

### 2.3 四种 `type`（`src/memdir/memoryTypes.ts`）

| `type` | 含义 |
|--------|------|
| `user` | 用户角色、目标、背景、沟通偏好 |
| `feedback` | 对模型工作方式的纠正或已验证的肯定 |
| `project` | 无法仅从代码/Git 推出的协作与进度上下文 |
| `reference` | 外部系统指针（工单、监控、文档站等） |

系统提示会引导**不要**把可从当前仓库直接推断的信息写进长期记忆。

### 2.4 新鲜度

在 `memoryFreshnessText` 中，**约一天以内**（按文件 mtime 换算的「天」——实现上对应 `memoryAgeDays` ≤ 1，即仍被视为 today / yesterday 的不提示）不附加说明；**更旧**的主题在被挂载时可能附带**陈旧提示**（`memoryFreshnessNote` 等，`memoryAge.ts`），引导模型先核对仓库再采信。

---

## 三、团队记忆与子代理记忆

### 3.1 团队记忆（TEAMMEM）

- 物理位置：**`memory/team/`**（`team/MEMORY.md` 为团队索引）。  
- **依赖 auto-memory 总开关**：`isTeamMemoryEnabled` 会先判断 `isAutoMemoryEnabled`。  
- 开启时提示可变为个人目录 + team 目录的双份说明（`buildCombinedMemoryPrompt`），并可有 **与服务端的 Pull/Push**（`services/teamMemorySync/`）。  
- **同步前提（实现）**：需 **OAuth 已启用**（`isTeamMemorySyncAvailable()` 等价于 `isUsingOAuth()`，与仅用 API Key 的场景不同）；可按环境覆盖同步基址 **`TEAM_MEMORY_SYNC_URL`**。  
- **语义摘要**：Pull 一般以**服务端为准**覆盖本地 key；Push 只上传**内容哈希相对服务端有变化**的条目；**仅删本地文件不会删除远端**，下次 Pull 可能恢复；含疑似密钥的文件会被**拒绝上传**（扫描规则见实现篇）。  
- 路径校验、symlink 防护等见 [03-implementation.md § 七、十四](./03-implementation.md)。

### 3.2 子代理记忆

- 按 **`scope`**：`user`（`~/.claude/agent-memory/<agentType>/`）、`project`（`<cwd>/.claude/agent-memory/`）、`local`（`<cwd>/.claude/agent-memory-local/`；若设 **`CLAUDE_CODE_REMOTE_MEMORY_DIR`** 则改为远端 `projects/<键>/agent-memory-local/`）。  
- **agent 类型名**中的 **`:`**（如插件命名空间）在路径中会换成 **`-`**（Windows 兼容）。  
- 使用 **`buildMemoryPrompt()`**：在同一段字符串内包含行为说明 + **`MEMORY.md` 正文**（子代理不走主会话的 `getClaudeMds` 链路）。  
- 用户在消息里 **@ 某子代理** 且该代理配置了 `memory` 时，**相关记忆预取**会在该代理的记忆目录上执行，而不是默认的 auto-memory 目录（见 [02 · 第六节 §6.2](./02-scenarios-and-flows.md#62-相关记忆预取何时启动扫哪何时塞进转录)）。  
- 官方 [Subagents](https://docs.anthropic.com/en/docs/claude-code/sub-agents) 亦提到子代理可维护独立持久记忆。

---

## 四、会话、Session Memory 与压缩

### 4.1 会话与转录

当前轮次依赖内存中的消息列表。项目下通常还有 **按会话的 JSONL 转录**；在部分功能开启时，提示里可能包含在转录目录 **grep** 的指引（见 `buildSearchingPastContextSection` 与 GrowthBook `tengu_coral_fern`）。

### 4.2 Session Memory

与 **auto-memory** 不同：文件在 **Claude 项目会话目录**下，形如 **`~/.claude/projects/<项目键>/<sessionId>/session-memory/summary.md`**（`getSessionMemoryPath()`，与 JSONL 转录同属该会话树；**不是** `~/.claude/session-memory/`——后者仅用于下文的自定义模板/提示）。

- **何时会跑后台更新**：依赖 **`registerPostSamplingHook`**；**远程模式**（`getIsRemoteMode()`）下 **`initSessionMemory` 直接 return、不注册**；且须 **`autoCompact` 开启**（与 compact 管线绑定）。总开关为 GrowthBook **`tengu_session_memory`**（在 hook 运行时惰性判断）；阈值可被 **`tengu_sm_config`** 覆盖（详见 [03 § 十三](./03-implementation.md)）。  
- 触发逻辑要求 **上下文 token 增长**达到配置阈值，并与 **工具调用次数**或「上一轮无 tool call」等条件组合（**token 阈值几乎始终必须满足**，避免过于频繁提取）。  
- Fork 子代理**只能 Edit 这一份 `summary.md`**，不能使用其它工具写别处。  
- **自定义**：默认模板与更新说明可从 **`~/.claude/session-memory/config/template.md`**、**`~/.claude/session-memory/config/prompt.md`** 覆盖（`loadSessionMemoryTemplate` / `loadSessionMemoryPrompt`）。  
- 当前仓库里 **`src/commands/summary/index.js`** 为禁用 stub（`isEnabled: () => false`），因此**不能**把 `/summary` 当作可用入口；但 **`manuallyExtractSessionMemory`** 内部函数仍存在，语义上仍是“绕过阈值手动触发一次摘要提取”。  
- **`/compact`** 在无自定义说明时，可优先尝试 **Session Memory compaction**。  
- **Away Summary**（离开一会儿的 recap）会读取 **`getSessionMemoryContent()`**，并只取最近约 **30** 条消息作上下文（见 `awaySummary.ts`）。

### 4.3 通用压缩（compact）

- **`/compact`**、**autoCompact**、**microcompact** 等用于压缩**对话消息**，释放上下文窗口。  
- **不会**替代或等同于对 `~/.claude/.../memory/` 的维护；那是 extract / AutoDream 等管道。  
- 子代理在 token 超阈值时也可在**隔离上下文**内 compact，避免破坏主会话 UI 状态。  
- **compaction 会清空 `getMemoryFiles` 缓存**时，InstructionsLoaded hook 的 reload reason 会记为 **`compact`** 而非误报为「新会话」（实现细节见 `claudemd.ts` 注释）。

---

## 五、何时写入磁盘记忆

### 5.1 自动提取（extractMemories）

- 主会话**一轮结束**、在 **`handleStopHooks`** 中满足门控时 **fire-and-forget**（`feature('EXTRACT_MEMORIES')`、`isExtractModeActive()`、非子代理、`isBareMode()` 为假时才会调度；`extractMemories` 内部另会 `getIsRemoteMode()` 早退）。  
- 使用 **fork 子代理**，工具权限：**可读全局，写仅限 auto-memory 目录**（与 AutoDream 共用 `createAutoMemCanUseTool`）。  
- 若本段对话里主代理已经 **Edit/Write** 过 auto-memory，则**跳过**提取以免重复（`hasMemoryWritesSince`）。  
- **远程模式**下实现可能直接 return（`getIsRemoteMode()`）。  
- 非交互场景退出前可能 **`drainPendingExtraction`（默认最多等约 60s）**，避免进程退出时强杀 fork。  
- 若 **`tengu_bramble_lintel`** 设为大于 1，提取会**按轮次节流**；**合并尾部运行**（`isTrailingRun`）会跳过该节流，以免积压上下文丢失。  
- 提取提示要求子代理**不要用 grep/git 去验证**对话里已出现的事实（省 turn）。

### 5.2 显式「记住……」

主代理在系统提示指导下可直接 **Write/Edit** `memory/`；若未写，仍可能由 5.1 在回合末补上。

### 5.3 `/remember`（Memory Review Skill）

内置 Skill **remember**：跨层审阅并**只出提案、默认不直接改文件**（`src/skills/bundled/remember.ts`）。**本仓库**中该 Skill 仅在 **`USER_TYPE=ant`** 时注册；**默认本地构建可能没有 `/remember`**。

### 5.4 AutoDream 与 `/dream`

- **AutoDream**：时间间隔 + **其它会话**数量等条件满足后后台整理（见 [04-autodream.md](./04-autodream.md)）。  
- **`/dream` Skill**：常受 **`KAIROS` / `KAIROS_DREAM`** 等功能开关控制，未必在当前构建启用。  
- **KAIROS 日更日志**模式下，新内容写入 **`logs/YYYY/MM/YYYY-MM-DD.md`**；**`getKairosActive()` 为真时 AutoDream 在门控中被关闭**。

---

## 六、与 index「统一梳理」的衔接

**规则线 / 材料线、`# claudeMd` 与 system memory 段、磁盘文件→API 总表、写回四条路径、`tengu_moth_copse`、易混对照、社区三层映射** 的 **唯一详述** 在 **[index.md · 统一梳理](./index.md#统一梳理读入写回与易混对照)**。请勿在 01/02 另找一长段重复说明。

**本专节只列使用侧「例外」**（统一梳理已写主会话默认路径）：

- **子代理**：`buildMemoryPrompt()`，**不**走主会话 `getClaudeMds`；路径与预取目录见 **§3.2**；预取行为细节见 [02 · §6.2](./02-scenarios-and-flows.md#62-相关记忆预取何时启动扫哪何时塞进转录)。  
- **说明类 rules 处理细节**（globs、`@` 递归、`claudeMdExcludes`、HTML 注释剥离等）：实现集中在 `claudemd.ts`，门控与常量见 [03](./03-implementation.md)。  
- **「本次不要用记忆」**：会话内当作 `MEMORY.md` 为空，**不删盘**（与 [index · 易混](./index.md#易混概念对照) 中「会话内约束」一致）。

**时间线与 Phase A/B**（何时 prepend、何时 consume 预取、何时 `handleStopHooks`）见 [02](./02-scenarios-and-flows.md)。

---

## 七、路径、环境变量与开关

### 7.1 自动记忆路径优先级（摘要）

1. **`CLAUDE_COWORK_MEMORY_PATH_OVERRIDE`** — 完整目录绝对路径（不展开 `~`）。  
2. **`settings.json` → `autoMemoryDirectory`** — 仅 **policy / flag / local / user**；**故意排除 projectSettings**（安全）。  
3. 默认 **`getMemoryBaseDir()/projects/<sanitized-root>/memory/`**；`getMemoryBaseDir()` 优先 **`CLAUDE_CODE_REMOTE_MEMORY_DIR`**，否则 `~/.claude`。

### 7.2 关闭或限制自动记忆

| 手段 | 作用 |
|------|------|
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` | 关闭 auto-memory 及依赖它的提取、AutoDream、remember、team sync 等 |
| `settings.json` → `autoMemoryEnabled: false` | 用户显式关闭（源码注释称也支持 **project 级** opt-out，与 `autoMemoryDirectory` **不得来自 project** 不同） |
| `CLAUDE_CODE_SIMPLE=1` 或 `--bare` | 精简模式：`SIMPLE` 下系统提示几乎只剩 CWD+日期（**无完整 memory 段**）；`bare` 关闭 stopHooks 内 prompt suggestion、**extract、AutoDream** 等 |
| `CLAUDE_CODE_REMOTE=1` 且未设 `CLAUDE_CODE_REMOTE_MEMORY_DIR` | 远程无持久目录时关闭 auto-memory |

`CLAUDE_CODE_DISABLE_AUTO_MEMORY` 若**已设置**为 `0` 或 `false`，在实现上视为显式**保持开启**（见 `paths.ts`）。

### 7.3 其它环境变量（摘要）

| 变量 | 含义 |
|------|------|
| `CLAUDE_CODE_REMOTE_MEMORY_DIR` | 远程/容器下记忆根目录 |
| `CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES` | 追加到记忆提示的额外条文 |

### 7.4 单文件体积

- **自动/团队记忆入口 `MEMORY.md`**：见 **§2.2** 与 **`truncateEntrypointContent`**（行数 + 字节上限）。  
- **其它说明类文件**：常量 **`MAX_MEMORY_CHARACTER_COUNT`（如 40000）** 用于状态 / doctor **告警阈值**（`claudemd.ts`），**不会**自动从 `claudeMd` 注入里删掉；需自行拆文件或写 `claudeMdExcludes`。

---

## 八、管理与编辑

- **遗忘**：自然语言说明要删哪类记忆，或删除对应 `.md` 并更新 `MEMORY.md` 索引行。  
- **编辑**：`/memory` 或直改磁盘文件。  
- **关闭 AutoDream**：`settings.json` → `autoDreamEnabled: false`（见 [04-autodream.md](./04-autodream.md)）。  
- 若仓库只有 **`AGENTS.md`**，官方建议在 `CLAUDE.md` 里 `@` 导入 —— 见官方 Memory 文档。

---

## 九、生命周期简图

```text
对话出现可持久化信息
  → 主代理写 memory/ 和/或 回合结束 extractMemories
  → 更新主题 .md + MEMORY.md
  → 下次启动：说明文件 + MEMORY.md 索引等进入**首条 meta user**（`# claudeMd`，见 [index · 统一梳理](./index.md#统一梳理读入写回与易混对照)）
  → 用户发消息：若 tengu_moth_copse 开启，可异步预取并挂载少量主题全文
  → 长会话：Session Memory / compact 维护当前线程可读性
  → 间隔满足：AutoDream 合并、去重、压索引（门控通过时）
```

---

## 十、快速参考

| 目标 | 做法 |
|------|------|
| 写团队规则 | 项目 `CLAUDE.md` / `.claude/rules/` |
| 跨会话记偏好 | 自动提取 + 或显式「记住」 |
| 编辑记忆 | `/memory` 或 `~/.claude/projects/.../memory/` |
| 审阅提案 | 上游 `/remember`；本仓库常需 `USER_TYPE=ant` |
| 本次不用磁盘记忆 | 「忽略记忆」类指令 |
| 关掉自动记忆 | `CLAUDE_CODE_DISABLE_AUTO_MEMORY` 或 `autoMemoryEnabled: false` |
| 关掉后台整合 | `autoDreamEnabled: false` |
| 概念 + 读入写回 + 易混（权威） | [index.md · 统一梳理](./index.md#统一梳理读入写回与易混对照) |
| 实现与门控 | [03-implementation.md](./03-implementation.md) · [04-autodream.md](./04-autodream.md) |
| 读社区文章时核对 | [06-external-reading.md](./06-external-reading.md) |

---

### 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · **01 使用指南（本文）** · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)

官方：[Anthropic Memory](https://docs.anthropic.com/en/docs/claude-code/memory) · [中文版](https://docs.anthropic.com/zh-CN/docs/claude-code/memory)
