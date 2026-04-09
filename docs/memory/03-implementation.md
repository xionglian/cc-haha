# 记忆与上下文 — 实现原理（源码对照）

> 本文按 **`src/**` 实现**逐项记录行为、门控、常量与数据流，供改代码与深度排障使用。**读写模型与易混概念**见 [index.md · 统一梳理](./index.md#统一梳理读入写回与易混对照)；**调用链与时间线**见 [02-scenarios-and-flows.md](./02-scenarios-and-flows.md)（本篇是字典式对照）；使用说明见 [01-usage-guide.md](./01-usage-guide.md)；阅读顺序见 [00-reading-guide.md](./00-reading-guide.md)。

---

## 一、源码文件索引

### 1.1 `src/memdir/`

| 文件 | 导出与职责 |
|------|------------|
| `paths.ts` | `getAutoMemPath`（memoize，key=`getProjectRoot()`）、`getMemoryBaseDir`、`getAutoMemEntrypoint`、`getAutoMemDailyLogPath`、`isAutoMemoryEnabled`、`isExtractModeActive`、`isAutoMemPath`、`hasAutoMemPathOverride`、`validateMemoryPath`（内部） |
| `memdir.ts` | `ENTRYPOINT_NAME`、`MAX_ENTRYPOINT_LINES`（200）、`MAX_ENTRYPOINT_BYTES`（25000）、`truncateEntrypointContent`、`DIR_EXISTS_GUIDANCE`、`DIRS_EXIST_GUIDANCE`、`ensureMemoryDirExists`、`buildMemoryLines`、`buildMemoryPrompt`、`buildSearchingPastContextSection`、`loadMemoryPrompt` |
| `memoryTypes.ts` | `MEMORY_TYPES`、`parseMemoryType`、`TYPES_SECTION_INDIVIDUAL`、`TYPES_SECTION_COMBINED`、`WHAT_NOT_TO_SAVE_SECTION`、`WHEN_TO_ACCESS_SECTION`、`MEMORY_DRIFT_CAVEAT`、`TRUSTING_RECALL_SECTION`、`MEMORY_FRONTMATTER_EXAMPLE` |
| `memoryScan.ts` | `scanMemoryFiles`、`formatMemoryManifest`；`MAX_MEMORY_FILES=200`、`FRONTMATTER_MAX_LINES=30`、`MemoryHeader` |
| `memoryAge.ts` | `memoryAgeDays`、`memoryAge`、`memoryFreshnessText`、`memoryFreshnessNote` |
| `findRelevantMemories.ts` | `findRelevantMemories` → `selectRelevantMemories`；`feature('MEMORY_SHAPE_TELEMETRY')` 时动态 `require('./memoryShapeTelemetry.js')` |
| `teamMemPaths.ts` | `isTeamMemoryEnabled`、`getTeamMemPath`、`getTeamMemEntrypoint`、`isTeamMemPath`、`isTeamMemFile`、`validateTeamMemWritePath`、`validateTeamMemKey`、`PathTraversalError`、`sanitizePathKey` |
| `teamMemPrompts.ts` | `buildCombinedMemoryPrompt(extraGuidelines?, skipIndex?)` |

### 1.2 聚合、上下文与附件

| 文件 | 职责 |
|------|------|
| `utils/claudemd.ts` | `getMemoryFiles`（memoize）、`getClaudeMds`、`filterInjectedMemoryFiles`、`MAX_MEMORY_CHARACTER_COUNT`（40000）、`truncateEntrypointContent` 应用于 **AutoMem / TeamMem** 读入、`clearMemoryFileCaches`、`getLargeMemoryFiles` |
| `context.ts` | `getUserContext` → `getClaudeMds(filterInjectedMemoryFiles(await getMemoryFiles()))` |
| `constants/prompts.ts` | `systemPromptSection('memory', () => loadMemoryPrompt())`；**`CLAUDE_CODE_SIMPLE`** 时整段系统提示退化为单行 CWD+Date，**无 memory 段** |
| `utils/attachments.ts` | `startRelevantMemoryPrefetch`、`getRelevantMemoryAttachments`、`readMemoriesForSurfacing`、`collectSurfacedMemories`、`memoryHeader`、`RELEVANT_MEMORIES_CONFIG`；主题挂载 **`MAX_MEMORY_LINES=200`**、**`MAX_MEMORY_BYTES=4096`** |

### 1.3 服务层

| 路径 | 职责 |
|------|------|
| `services/extractMemories/extractMemories.ts` | `initExtractMemories`、`executeExtractMemories`、`drainPendingExtraction`、`createAutoMemCanUseTool` |
| `services/extractMemories/prompts.ts` | `buildExtractAutoOnlyPrompt`、`buildExtractCombinedPrompt` |
| `services/autoDream/*` | `autoDream.ts`、`config.ts`、`consolidationPrompt.ts`、`consolidationLock.ts` |
| `services/SessionMemory/*` | `sessionMemory.ts`、`sessionMemoryUtils.ts`、`prompts.ts`（模板、更新提示、`MAX_SECTION_LENGTH`、`MAX_TOTAL_SESSION_MEMORY_TOKENS`） |
| `services/teamMemorySync/index.ts` | `pullTeamMemory`、`pushTeamMemory`、`syncTeamMemory`、`createSyncState`、`hashContent`、`batchDeltaByBytes`、`isTeamMemorySyncAvailable` |
| `services/awaySummary.ts` | `RECENT_MESSAGE_WINDOW=30`、`generateAwaySummary`、`querySource: 'away_summary'` |
| `services/AgentSummary/agentSummary.ts` | 子代理定时摘要，`SUMMARY_INTERVAL_MS=30000`，`canUseTool` 全 deny，`skipTranscript` 等 |
| `query/stopHooks.ts` | `handleStopHooks` 内调度 extract、AutoDream、`saveCacheSafeParams` |

### 1.4 其它

| 文件 | 职责 |
|------|------|
| `tools/AgentTool/agentMemory.ts` | `getAgentMemoryDir`、`isAgentMemoryPath`、`loadAgentMemoryPrompt`、`getAgentMemoryEntrypoint` |
| `utils/memoryFileDetection.ts` | `isAutoManagedMemoryFile`、`isMemoryDirectory`、`detectSessionFileType`、`detectSessionPatternType`、`memoryScopeForPath`、`isShellCommandTargetingMemory`、`isAutoManagedMemoryPattern` |
| `utils/memory/types.ts` | `MemoryType` 枚举含 `AutoMem`、`TeamMem` 等 |
| `utils/hooks.ts` | `InstructionsMemoryType`：**不含** AutoMem/TeamMem；`executeInstructionsLoadedHooks` |
| `skills/bundled/remember.ts` | **`USER_TYPE==='ant'`** 且 `isAutoMemoryEnabled()` 时注册 **`remember`** Skill |
| `utils/permissions/filesystem.ts` | `getSessionMemoryPath`、`getSessionMemoryDir`（Session Memory 物理路径） |

---

## 二、`paths.ts`：自动记忆路径与安全

### 2.1 `isAutoMemoryEnabled()` 完整优先级

注释与实现一致（**先处理 env 真值/假值，再 SIMPLE，再远程，再 settings，默认开**）：

1. `CLAUDE_CODE_DISABLE_AUTO_MEMORY`：**truthy** → **关**  
2. 同一变量 **已设置** 且 **`isEnvDefinedFalsy`**（如 `0`、`false`）→ **开**（显式保持开启）  
3. `CLAUDE_CODE_SIMPLE` **truthy** → **关**（与 `prompts.ts` 去掉 memory 段、stopHooks 跳过 extract/Dream 等一致）  
4. `CLAUDE_CODE_REMOTE` **truthy** 且未设 `CLAUDE_CODE_REMOTE_MEMORY_DIR` → **关**  
5. `getInitialSettings().autoMemoryEnabled !== undefined` → 跟随该布尔值  
6. 默认 **开**  

注释称 **`autoMemoryEnabled` 支持 project-level opt-out**（与 `autoMemoryDirectory` **排除 projectSettings** 不同——后者专防恶意仓库路径）。

### 2.2 `isExtractModeActive()`

- **`tengu_passport_quail` 为 false** → **false**（主流程仍须 **`feature('EXTRACT_MEMORIES')`** 与 `stopHooks` 配合）。  
- 否则：**非非交互会话** → true；**非交互** 则需 **`tengu_slate_thimble`**。

### 2.3 `getMemoryBaseDir()`

1. `CLAUDE_CODE_REMOTE_MEMORY_DIR` 有值 → 用之  
2. 否则 `getClaudeConfigHomeDir()`（通常 `~/.claude`）

### 2.4 `getAutoMemPath()` 解析顺序

1. **`CLAUDE_COWORK_MEMORY_PATH_OVERRIDE`**：`validateMemoryPath(raw, **expandTilde: false**)` — Cowork/SDK 须传绝对路径，**不展开 `~`**  
2. **`autoMemoryDirectory`**：仅 **`policySettings` / `flagSettings` / `localSettings` / `userSettings`**；**`expandTilde: true`**（可 `~/`）；**排除 projectSettings**（防 `~/.ssh` + filesystem carve-out）  
3. 默认：`join(getMemoryBaseDir(), 'projects', sanitizePath(getAutoMemBase()), 'memory') + sep`，**NFC 规范化**  
   - `getAutoMemBase()` = `findCanonicalGitRoot(getProjectRoot()) ?? getProjectRoot()`（**多 worktree 共享**，issue #24382）

**Memoize**：按 `getProjectRoot()` 失效；注释说明为减轻 `isAutoManagedMemoryFile` 热路径上的 settings 解析。

### 2.5 `validateMemoryPath` 拒绝条件

- 空、相对路径、规范化后长度 `<3`、Windows 盘符根 `^[A-Za-z]:$`、`\\` UNC、`//`、含 `\0`  
- `expandTilde` 为 true 时：`~/` 展开后若剩余段规范化后为 `.` 或 `..` → **拒绝**（避免匹配整个 `$HOME`）

### 2.6 `isAutoMemPath` 与写权限

- 路径 **`normalize` 后以 `getAutoMemPath()` 为前缀**（防 `..` 绕过）。  
- **`hasAutoMemPathOverride()` 为 true** 时：**仍**匹配 auto-mem，但 **`filesystem.ts` 写 carve-out 与 settings 覆盖分支不同**（注释：override 用于绕过 DANGEROUS_DIRECTORIES；**settings 的 autoMemoryDirectory 仍有 carve-out**）。

### 2.7 `hasAutoMemPathOverride()`

`CLAUDE_COWORK_MEMORY_PATH_OVERRIDE` 校验通过即为 true — SDK 可用其判断是否在自定义系统提示下仍注入 memory 策略。

### 2.8 日更日志路径

`getAutoMemDailyLogPath(date)` → `<autoMemPath>/logs/YYYY/MM/YYYY-MM-DD.md`

---

## 三、`memdir.ts`：提示、截断与 `loadMemoryPrompt` 分支

### 3.1 `truncateEntrypointContent`

- 先按 **行** 截断到 `MAX_ENTRYPOINT_LINES`；**字节上限按截断前全文**判断（防「200 行但每行极长」）。  
- 字节截断在 **最后一个换行** 处截断，避免断行中。  
- 警告文案区分：仅超长行 / 仅超行数 / 二者兼有。

### 3.2 `buildMemoryLines(displayName, memoryDir, extraGuidelines?, skipIndex?)`

- **`skipIndex === false`**：`## How to save memories` 为 **两步**（主题文件 + `MEMORY.md` 指针行，约 150 字符建议）。  
- **`skipIndex === true`**：**单文件**流程，无 Step2。  
- 含 **`TYPES_SECTION_INDIVIDUAL`**、`WHAT_NOT_TO_SAVE_SECTION`、`WHEN_TO_ACCESS_SECTION`、`TRUSTING_RECALL_SECTION`、与 **Plan/Task 分工**段落。  
- 末尾拼接 **`buildSearchingPastContextSection(memoryDir)`**（见下）。

### 3.3 `buildSearchingPastContextSection`

- 门控：**`tengu_coral_fern`**。  
- `projectDir = getProjectDir(getOriginalCwd())`。  
- **`hasEmbeddedSearchTools() || isReplModeEnabled()`** → 提示里用 **shell `grep -rn`**；否则用 **`GREP_TOOL_NAME`** 工具文案。  
- 两段：**memory 目录 `*.md`**、**`projectDir` 下 `*.jsonl` 转录**。

### 3.4 `buildMemoryPrompt`（子代理 / agent memory）

- **同步** `readFileSync` `memoryDir + ENTRYPOINT_NAME`；**不** `mkdir`（调用方负责 `ensureMemoryDirExists`）。  
- 有内容则 `truncateEntrypointContent` + **`logMemoryDirCounts`**（`tengu_memdir_loaded`，含 `content_length`、`was_truncated` 等）。

### 3.5 `buildAssistantDailyLogPrompt`（KAIROS）

- 条件：`feature('KAIROS') && autoEnabled && getKairosActive()`。  
- 日志路径在提示里写 **模式** `logs/YYYY/MM/YYYY-MM-DD.md`，**不内联当天日期**（系统提示被 cache，跨午夜靠 **`date_change` attachment**）。  
- **`skipIndex === true`** 时 **省略** 关于 `MEMORY.md` 的那段（数组为空）。  
- **与 TEAMMEM 不组合**（注释：append-only 日志与 team sync 共享 `MEMORY.md` 模型不兼容）。

### 3.6 `loadMemoryPrompt()` 总流程

1. `skipIndex = tengu_moth_copse`  
2. 若 **KAIROS 分支** → `buildAssistantDailyLogPrompt(skipIndex)` + `logMemoryDirCounts`  
3. `CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES` 非空 → 作为 `extraGuidelines` 传入各 builder  
4. **`feature('TEAMMEM') && isTeamMemoryEnabled()`** → **`ensureMemoryDirExists(teamDir)`**（递归建 `team`，顺带建 auto 父目录）→ **`buildCombinedMemoryPrompt`** + 对 auto/team 各打 `tengu_memdir_loaded`  
5. 否则若 **`autoEnabled`** → **`ensureMemoryDirExists(autoDir)`** → **`buildMemoryLines('auto memory', ...)`** 拼成字符串  
6. 若关 → **`tengu_memdir_disabled`**（`disabled_by_env_var` / `disabled_by_setting`）；若 **`tengu_herring_clock`** → **`tengu_team_memdir_disabled`**  
7. 关时返回 **`null`**

---

## 四、`memoryTypes.ts` 与提取提示

- **`parseMemoryType`**：非字符串或非法值 → `undefined`（**无 type 的旧文件仍可用**）。  
- **`TYPES_SECTION_COMBINED`**：含 `<scope>`（private/team）、feedback **团队 vs 私人**、project **偏 team**、reference **通常 team**；团队提示 **`WHAT_NOT_TO_SAVE` 后追加**：不得在 team 记密钥等。  
- **`WHAT_NOT_TO_SAVE_SECTION`**：含「即使用户要求保存 PR 列表等，也要提炼非显而易见信息」的闸门。  
- **`extract/prompts.ts`**：`skipIndex` 时提取子代理 **不要求写 MEMORY.md 第二步**；`buildExtractCombinedPrompt` 在 **`!feature('TEAMMEM')`** 时退回 auto-only。  
- **opener**：限定工具集、**禁止 `Bash rm`**、要求 **先并行 Read 再并行 Write/Edit**、**仅用最近 ~N 条消息**、**禁止**为验证而去 grep 源码/git。

---

## 五、扫描与侧路选择

### 5.1 `scanMemoryFiles`

- `readdir(memoryDir, { recursive: true })`；**`.md` 且 `basename !== 'MEMORY.md'`**。  
- 每文件 **`readFileInRange` 前 FRONTMATTER_MAX_LINES 行** + `parseFrontmatter`。  
- **`Promise.allSettled`**，失败条目丢弃。  
- **`mtime` 降序**，**`slice(0, 200)`**。

### 5.2 `findRelevantMemories`

- 参数：`query`、`memoryDir`、`signal`、`recentTools?`、`alreadySurfaced?`。  
- **`selectRelevantMemories`**：`getDefaultSonnetModel()`、`skipSystemPromptPrefix: true`、`max_tokens: 256`、**`json_schema`** `{ selected_memories: string[] }`、`querySource: 'memdir_relevance'`。  
- 返回路径 **必须在 manifest 的 filename 集合内**（防幻觉）。  
- **`recentTools`**：系统提示要求 **不选** 这些工具的「用法参考」类记忆，**仍可选** warnings/gotchas。

---

## 六、新鲜度（`memoryAge.ts`）

- **`memoryAgeDays`**：`floor((now-mtime)/86400000)`，**clamp ≥ 0**。  
- **`memoryFreshnessText`**：**≤1 天** 返回 **空字符串**（避免噪音）；**>1 天** 英文陈旧说明。  
- **`memoryFreshnessNote`**：包 `<system-reminder>`。

---

## 七、TEAMMEM：`teamMemPaths` 与 `teamMemPrompts`

### 7.1 门控与路径

- **`isTeamMemoryEnabled()`**：**先** `isAutoMemoryEnabled()`，**再** **`tengu_herring_clock`**。  
- **`getTeamMemPath()`** = `join(getAutoMemPath(), 'team') + sep`  
- **`getTeamMemEntrypoint()`** = `.../team/MEMORY.md`

### 7.2 安全（写入 / 服务端 key）

- **`validateTeamMemWritePath`** / **`validateTeamMemKey`**：`resolve` 后前缀检查 + **`realpathDeepestExisting` + `isRealPathWithinTeamDir`**，防 **symlink 逃出 team 目录**（含 **dangling symlink**、`ELOOP`）。  
- **`sanitizePathKey`**：`\0`、URL 编码 `..`、NFKC 归一化攻击、反斜杠、绝对路径 key。  
- **`isTeamMemPath`**：仅 **`resolve` + 前缀**（**不**解析 symlink — 注释写明写校验应用 async 版本）。

### 7.3 `buildCombinedMemoryPrompt`

- 双目录：`DIRS_EXIST_GUIDANCE`、`TYPES_SECTION_COMBINED`、团队 **敏感数据** 禁令、**`buildSearchingPastContextSection(autoDir)`**（仅 auto 路径 — 与实现一致）。

---

## 八、`claudemd.ts`：`getMemoryFiles` 与用户上下文

### 8.1 加载顺序（摘要）

1. **Managed** `CLAUDE.md` + Managed `.claude/rules/*.md`  
2. **User**（若 `userSettings` 启用）+ User rules  
3. 自 **文件系统根向 CWD** 遍历：每层 **Project**（`CLAUDE.md`、`.claude/CLAUDE.md`、rules）、**Local** `CLAUDE.local.md`  
4. **嵌套 worktree**（`gitRoot` 与 `canonicalRoot` 不同且 cwd 在 worktree 内）：**跳过**主仓工作树里、位于 canonical 内但 **不在** worktree 内的 **Project** 检出文件，避免与 worktree 重复；**Local 仍加载**（issue #29599）  
5. **`CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`**：额外目录的 Project 文件  
6. **`isAutoMemoryEnabled()`** → **`getAutoMemEntrypoint()`** 作为 **AutoMem**（存在则读）  
7. **`feature('TEAMMEM') && isTeamMemoryEnabled()`** → **TeamMem** 入口

### 8.2 AutoMem / TeamMem 正文处理

- **`parseMemoryFileContent`**：对 **`type === 'AutoMem' || 'TeamMem'`** 使用 **`truncateEntrypointContent`**（与 `MEMORY.md` 行/字节上限一致）。

### 8.3 `filterInjectedMemoryFiles`

- **`tengu_moth_copse === true`** → 过滤掉 **`AutoMem` 与 `TeamMem`**（避免与附件路径重复注入 `claudeMd`）。  
- 注释：`claudemd` / `/context` 等须走此过滤器以反映真实上下文。

### 8.4 InstructionsLoaded Hook

- **AutoMem/TeamMem 不触发** `executeInstructionsLoadedHooks`（不算「说明文件」）。  
- **`forceIncludeExternal`** 为 true 的路径（如外链审批）**不** fire hook，防重复。

### 8.5 大文件

- **`MAX_MEMORY_CHARACTER_COUNT = 40000`**：`getLargeMemoryFiles` 过滤；与说明类注入策略相关。

---

## 九、附件与相关记忆预取（`attachments.ts`）

### 9.1 `startRelevantMemoryPrefetch` 前置条件（**全部**满足）

1. **`isAutoMemoryEnabled()`**  
2. **`tengu_moth_copse === true`**  
3. 存在 **最后一条非 `isMeta` 的 user 消息**  
4. **`getUserMessageText`** 非空且 **trim 后含空白**（**单字/单词提示不预取**）  
5. **`collectSurfacedMemories(messages).totalBytes < RELEVANT_MEMORIES_CONFIG.MAX_SESSION_BYTES`**（**60×1024**；compact 后历史附件消失会重置预算）

### 9.2 `getRelevantMemoryAttachments`

- **`extractAgentMentions(input)`**：若用户 **@ 某 agent**，且该 agent 定义含 **`memory`**，则 **只搜该 agent 的 `getAgentMemoryDir(agentType, scope)`**；否则 **`[getAutoMemPath()]`**。  
- 多目录并行 `findRelevantMemories`，结果 **flat** 后 **`readFileState` 与 `alreadySurfaced` 去重**，**`slice(0, 5)`**。  
- **`readMemoriesForSurfacing`**：**每文件** 最多 **200 行 + 4096 字节**（`readFileInRange` + `truncateOnByteLimit`），超长附 **读全文件用 Read 工具** 的提示。

### 9.3 生命周期

- **`query.ts`**：`using startRelevantMemoryPrefetch`；**`Symbol.dispose`** 中止子 AbortController，打 **`tengu_memdir_prefetch_collected`**（`hidden_by_first_iteration`、`latency_ms` 等）。

---

## 十、`extractMemories.ts`

### 10.1 初始化与闭包状态（`initExtractMemories`）

| 状态 | 含义 |
|------|------|
| `lastMemoryMessageUuid` | 游标；成功跑完后推进到本轮最后消息 |
| `turnsSinceLastExtraction` | 与 **`tengu_bramble_lintel`**（默认 **null→每 1 轮**）配合节流 |
| `inProgress` | 防重入；重入时 **`pendingContext` 覆盖**为最新 |
| `inFlightExtractions` | `drainPendingExtraction` 等待集合 |
| `hasLoggedGateFailure` | `tengu_passport_quail` 关时 **ant** 打 **`tengu_extract_memories_gate_disabled` 一次** |

### 10.2 `executeExtractMemoriesImpl` 门控

- **`toolUseContext.agentId`** → return  
- **`!tengu_passport_quail`** → return  
- **`!isAutoMemoryEnabled()`** → return  
- **`getIsRemoteMode()`** → return  
- **`inProgress`** → 只 **`pendingContext`** + **`tengu_extract_memories_coalesced`**，不 await

### 10.3 `runExtraction` 核心步骤

1. **`hasMemoryWritesSince`**（主会话 assistant **Edit/Write 命中 `isAutoMemPath`**）→ 跳过，推进游标，**`tengu_extract_memories_skipped_direct_write`**  
2. **非 `isTrailingRun`**：`turnsSinceLastExtraction++`，若 **< bramble_lintel** → return  
3. **`scanMemoryFiles` + `formatMemoryManifest`**（节流之后才扫，省 CPU）  
4. 提示：`buildExtractCombinedPrompt` 或 `buildExtractAutoOnlyPrompt`（**`skipIndex` = moth_copse**）  
5. **`runForkedAgent`**：`createAutoMemCanUseTool(memoryDir)`、`skipTranscript: true`、`maxTurns: 5`、`querySource: 'extract_memories'`  
6. **成功**才推进 **`lastMemoryMessageUuid`**；**`basename !== MEMORY.md` 的写入** → **`createMemorySavedMessage`**，**`teamCount`** 可选

### 10.4 `createAutoMemCanUseTool`

- **REPL 工具名**：allow（内层仍走 wrapper 校验）  
- **Read / Grep / Glob**：allow  
- **Bash**：仅 **`tool.isReadOnly(parsed)`**  
- **Edit / Write**：仅 **`isAutoMemPath(file_path)`**  
- 其它：**deny** + **`tengu_auto_mem_tool_denied`**

### 10.5 `drainPendingExtraction(timeoutMs=60000)`

- `print.ts` 在 flush 后、shutdown 前调用，避免 fork 被强杀。

---

## 十一、`stopHooks.ts` 中的调度顺序

1. **`repl_main_thread` / `sdk`**：`saveCacheSafeParams(createCacheSafeParams(...))`  
2. **TEMPLATES + `CLAUDE_JOB_DIR` + 主线程 + 无 agentId**：**await**（带 60s race）**job classifier**  
3. **`!isBareMode()`**：  
   - Prompt Suggestion（env 未禁用）  
   - **`feature('EXTRACT_MEMORIES') && !agentId && isExtractModeActive()`** → **void extract**  
   - **`!agentId`** → **void executeAutoDream**（AutoDream **内部**再门控 KAIROS/remote 等）  
4. **bare / SIMPLE**：上述后台 **全部跳过**（注释：`-p` 脚本、关机争用）

**注意**：extract 的 **`isAutoMemoryEnabled`** 在模块内部检查；AutoDream **无** `feature()` 包裹，始终尝试调用 runner，由 **`isGateOpen`** 早退。

---

## 十二、AutoDream 与锁（补充常量）

| 常量 | 值 | 说明 |
|------|-----|------|
| `SESSION_SCAN_INTERVAL_MS` | 10 分钟 | 时间门过、会话数不足时 **限流扫盘** |
| `HOLDER_STALE_MS` | 1 小时 | 锁 **mtime** 在此时间内且 **PID 仍存活** → 视为占用 |
| `LOCK_FILE` | `.consolidate-lock` | 位于 **`getAutoMemPath()`** 下 |
| `tryAcquireConsolidationLock` | — | 写 **当前 PID**；**双竞争者** 读回非己 PID → **return null** |
| `rollbackConsolidationLock(0)` | — | **unlink** 锁文件 |
| `recordConsolidation` | — | 手动 **`/dream`** **乐观**写锁；**无**完成回调 |
| `isForced()` | 恒 false | 测试桩位，**生产不绕过门控** |

**Dream 进度**：`makeDreamProgressWatcher` 收集 **Edit/Write 的 `file_path`** 入 **`filesTouched`**（**不含** Bash 重定向间接写）。**`DreamTask`** 保留最近 **`MAX_TURNS=30`** 条摘要。

---

## 十三、Session Memory（`services/SessionMemory`）

### 13.1 功能门控与初始化

- **运行钩子**：**`registerPostSamplingHook(extractSessionMemory)`** 在 **`initSessionMemory()`** 中注册，但 **`getIsRemoteMode()`** → **直接 return 不注册**。  
- **另需 `isAutoCompactEnabled()`** 为 true，否则 **不注册** hook（Session Memory 与 compact 路径绑定）。  
- **每次执行**：**`tengu_session_memory`**（GrowthBook）为 true；**ant** 在失败时打 **`tengu_session_memory_gate_disabled` 一次**。  
- **远程阈值覆盖**：**`tengu_sm_config`** → `setSessionMemoryConfig`（仅 **正数** 字段覆盖默认值）。

### 13.2 默认阈值（`DEFAULT_SESSION_MEMORY_CONFIG`）

- `minimumMessageTokensToInit`: **10000**  
- `minimumTokensBetweenUpdate`: **5000**  
- `toolCallsBetweenUpdates`: **3**  
- 计量：**`tokenCountWithEstimation(messages)`**，与 autocompact **同一套**

### 13.3 `shouldExtractMemory` 逻辑（摘要）

- 未初始化且未达 **init 阈值** → false；达标 → **`markSessionMemoryInitialized()`**  
- **更新条件**（**token 增量阈值必须满足**）：  
  - **(token 阈值 ∧ 工具调用数阈值)** **或** **(token 阈值 ∧ 上一轮 assistant 无 tool calls)**  
- 满足时在函数末尾推进 **`lastMemoryMessageUuid`**

### 13.4 Fork 与工具

- **`createMemoryFileCanUseTool(memoryPath)`**：**仅允许** 对 **该 `summary.md` 路径** 的 **Edit**；其它全 deny。  
- **`querySource: 'session_memory'`**；内部手动提取函数（`manuallyExtractSessionMemory`）的 fork label 为 **`session_memory_manual`**。当前仓库 **`src/commands/summary/index.js`** 为禁用 stub，不应把 `/summary` 视作可用命令入口。

### 13.5 文件与模板

- **`setupSessionMemoryFile`**：`sessionMemoryDir` **mkdir 0o700**，文件 **wx 创建 0o600**，缺失时写入 **`loadSessionMemoryTemplate()`**  
- 自定义模板：**`~/.claude/session-memory/config/template.md`**  
- 自定义更新提示：**`~/.claude/session-memory/config/prompt.md`**（`{{currentNotes}}`、`{{notesPath}}` 等）

### 13.6 并发等待

- **`waitForSessionMemoryExtraction`**：最多等 **15s**，若 **`markExtractionStarted` 后 >60s** 视为 stale **不再等**

---

## 十四、团队记忆同步（`teamMemorySync/index.ts`）

### 14.1 API 形态（注释中的契约）

- **GET** `/api/claude_code/team_memory?repo=` → 全文 + **entryChecksums**  
- **GET** `...&view=hashes` → 仅 hashes（412 冲突后刷新用）  
- **PUT** 同上 → **upsert**；PUT 体中 **未出现的 key 服务端保留**  
- **404**：尚无远端数据

### 14.2 语义要点

- **Pull**：**服务端按 key 覆盖本地**  
- **Push**：**仅上传本地 hash 与 `serverChecksums` 不一致的 key**  
- **本地删文件不会删服务端**；下次 pull **会恢复**  
- **Push 冲突（412）**：最多 **`MAX_CONFLICT_RETRIES=2`** 次 **`fetchTeamMemoryHashes`** 重算 delta  
- **同 key 双方修改**：**以本地覆盖服务端**（注释：**不做内容级 merge**）

### 14.3 客户端常量

- **`TEAM_MEMORY_SYNC_TIMEOUT_MS`**: 30000  
- **`MAX_FILE_SIZE_BYTES`**: 250000（单文件；超大 **跳过上传/拉取**）  
- **`MAX_PUT_BODY_BYTES`**: 200000（**`batchDeltaByBytes`** 分批 PUT）  
- **`MAX_RETRIES`**: 3（fetch）；push 循环见上  
- **Endpoint 基址**：**`TEAM_MEMORY_SYNC_URL`** 或 OAuth **`BASE_API_URL`**

### 14.4 密钥扫描

- **`scanForSecrets`**（gitleaks 类规则）：命中则 **该文件不参与上传**，**`tengu_team_mem_secret_skipped`**

### 14.5 可用性

- **`isTeamMemorySyncAvailable()`**：**firstParty** provider + **Anthropic 官方 base URL** + OAuth token 含 **inference + profile** scope

---

## 十五、子代理记忆（`agentMemory.ts`）

- **`sanitizeAgentTypeForPath`**：`:` → `-`（Windows / 插件命名空间）  
- **user**：`join(getMemoryBaseDir(), 'agent-memory', dirName) + sep`  
- **project**：`join(getCwd(), '.claude', 'agent-memory', dirName) + sep`  
- **local**：无 `CLAUDE_CODE_REMOTE_MEMORY_DIR` 时 **`cwd/.claude/agent-memory-local/`**；有则 **`remote/projects/<sanitized-git-root>/agent-memory-local/`**  
- **`loadAgentMemoryPrompt`**：**void ensureMemoryDirExists**（fire-and-forget）+ **`buildMemoryPrompt`** + **scope 说明条** + **Cowork extra guidelines**

---

## 十六、`memoryFileDetection.ts` 要点

- **`detectSessionFileType`**：路径须在 **`getClaudeConfigHomeDir()`** 下；**`session-memory/*.md`**、**`projects/**/*.jsonl`**  
- **`memoryScopeForPath`**：**先 team 再 personal**（team 是 auto 子目录）  
- **`isAutoManagedMemoryFile`**：auto、team、session、agent-mem；**不含** CLAUDE.md/rules  
- **`isMemoryDirectory`**：`normalize` + **可匹配** `getAutoMemPath()`、agent-memory、team、config 下 projects、session-memory 等（**含 Cowork override** 路径）

---

## 十七、其它机制（简表）

| 机制 | 源码要点 |
|------|----------|
| **Away Summary** | 最近 **30** 条消息 + **`getSessionMemoryContent()`**；**`getSmallFastModel()`**；**无 tools** |
| **Agent Summary** | **30s** 定时；**`getAgentTranscript`**；**canUseTool 全 deny**；**`querySource: 'agent_summary'`**（见文件后半） |
| **remember Skill** | 仅 **ant**；**只出提案不改文件**；依赖 **`isAutoMemoryEnabled()`** |
| **SIMPLE 模式** | **`getSystemPrompt`** 极短返回 → **无** `loadMemoryPrompt` 参与的完整段 |

---

## 十八、遥测事件名（记忆相关，便于日志检索）

| 事件 | 触发场景 |
|------|----------|
| `tengu_memdir_loaded` | 加载 memory 目录统计 |
| `tengu_memdir_disabled` / `tengu_team_memdir_disabled` | 关 auto-mem / team 队列 |
| `tengu_memdir_prefetch_collected` | 预取 dispose |
| `tengu_extract_memories_*` | gate_disabled / coalesced / skipped_direct_write / extraction / error |
| `tengu_auto_mem_tool_denied` | extract/dream fork 工具被拒 |
| `tengu_auto_dream_fired` / `completed` / `failed` | AutoDream |
| `tengu_session_memory_*` | init / gate_disabled / extraction / manual / loaded |
| `tengu_team_mem_sync_pull` / `push` | 团队同步 |
| `tengu_team_mem_secret_skipped` / `tengu_team_mem_entries_capped` | 密钥跳过 / 条目上限 |
| `tengu_claudemd__initial_load` | 首次 getMemoryFiles 统计 |

---

## 十九、GrowthBook / 动态配置键（记忆相关）

| 键 | 作用 |
|----|------|
| `tengu_moth_copse` | `skipIndex`；**预取开关**；**filterInjectedMemoryFiles** |
| `tengu_coral_fern` | Searching past context 段落 |
| `tengu_herring_clock` | 团队记忆 cohort |
| `tengu_passport_quail` | extract 总开关（与 `feature('EXTRACT_MEMORIES')` 并用） |
| `tengu_slate_thimble` | 非交互下允许 extract |
| `tengu_bramble_lintel` | extract **轮次节流**（null 视为 1） |
| `tengu_onyx_plover` | AutoDream **`enabled` / minHours / minSessions** |
| `tengu_session_memory` | Session Memory 总开关 |
| `tengu_sm_config` | Session Memory 阈值远程覆盖 |
| `MEMORY_SHAPE_TELEMETRY` | 侧路选择形状（bundle feature） |

**Bundle feature**（`bun:bundle`）：**`EXTRACT_MEMORIES`**、**`TEAMMEM`**、**`KAIROS`** 等控制 **是否链接对应模块**；与 GrowthBook **并列**。

---

## 二十、端到端数据流（汇总）

```text
进程启动
  prompts: systemPromptSection('memory', loadMemoryPrompt) — 或 SIMPLE 跳过
  context: getUserContext → getClaudeMds(filterInjectedMemoryFiles(getMemoryFiles()))

用户回合（moth_copse 开）
  query: using startRelevantMemoryPrefetch → sideQuery 选题 → 附件 relevant_memories

主会话对话；主代理可 Edit/Write auto-mem

postSamplingHook（主线程、非 remote、autoCompact 开、tengu_session_memory）
  → Session Memory fork（仅 Edit summary.md）

回合结束 stopHooks（非 bare）
  → executeExtractMemories（feature + passport_quail + auto-mem + 非 remote + 非 agent）
  → executeAutoDream（非 agent；内部门控 KAIROS/remote/auto-mem/autoDreamEnabled/时间/会话/锁）

print 退出路径
  → drainPendingExtraction(60000)

TEAMMEM + OAuth
  → watcher 调 pull/push；pull 写盘后可 clearMemoryFileCaches
```

---

### 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · **03 实现原理（本文）** · [04 AutoDream](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
