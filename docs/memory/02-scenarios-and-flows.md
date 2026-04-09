# 场景与端到端流程（对照源码）

## 导读

Claude Code 里和「记忆」相关的逻辑分散在 **拼 prompt**、**跑对话循环**、**起子进程写盘**、**监听目录同步** 等多处。如果只按文件名查，很容易只见树木不见森林。本文做一件事：**用一条时间线，把「磁盘上的文件 → 某次 API 请求里的 system/messages → 回合末又写回哪里」串起来**。

更细的 **门控条件、常量、安全校验** 在 [03-implementation.md](./03-implementation.md)。**本文与 03 不一致时，以你检出的 `src/` 为准**。全系 **篇目关系与阅读顺序**见 [00-reading-guide.md](./00-reading-guide.md)。

**建议读法**：先读 **[index · 统一梳理](./index.md#统一梳理读入写回与易混对照)**（全系概念 **唯一** 详述），再读本篇 **零节**（分工）→ **一**（时钟）→ **一点五**（主链路）→ **三**（§3.1 源码索引、§3.7 API 落点表）→ **四～七**（单回合清单、三副本、子系统实现锚点、缓存）。**约定**：文中的仓库路径、模型回复内容为 **示意**；**模板句式、对象键名、源码中的字面量**（如 `60 * 1024`）与实现一致；**不**臆测 GrowthBook 各开关在你环境下的默认值。

---

## 目录

- [导读](#导读)
- [零、本文与 index「统一梳理」的分工](#零本文与-index统一梳理的分工)
- [一、三种时钟：进程、用户回合、`queryLoop` 迭代](#一三种时钟进程用户回合queryloop-迭代)
- [一点五、主链路：入口、调用链与设计意图](#一点五主链路入口调用链与设计意图)
- [三、源码索引（§3.1）与 API 落点（§3.7）](#三源码索引31与-api-落点37)
  - [§3.7 记忆与上下文在 system 与 user、assistant 中的落点](#37-记忆与上下文在-system-与-userassistant-中的落点)
- [四、单用户回合：从启动到 `handleStopHooks`](#四单用户回合从启动到-handlestophooks)
- [五、`messages` 的三份副本与工具轮示意](#五messages-的三份副本与工具轮示意)
- [六、子系统：模型怎么「读到」、系统怎么「写回」](#六子系统模型怎么读到系统怎么写回)
- [七、缓存、场景对照与运行边界](#七缓存场景对照与运行边界)
- [附录 A 源码索引](#附录-a-源码索引)
- [附录 B 设计取舍与反事实](#附录-b-设计取舍与反事实)
- [本系列导航](#本系列导航)

---

## 零、本文与 index「统一梳理」的分工

- **[index.md · 统一梳理](./index.md#统一梳理读入写回与易混对照)**：**唯一**维护「读入两线、写回四线、磁盘→API 总表、`tengu_moth_copse`、易混对照、社区三层映射」——**本篇以下各节不再重复这些定义**。  
- **本篇专精**：**三种时钟**（本节下）、**`queryLoop` 与 `callModel` 调用链（一点五）**、**§3.1 源码索引**、**§3.7 API 角色落点表**、单回合步骤清单、**三份 `messages` 副本**、**预取 consume 行号级说明（§6.2）**、缓存失效与附录。

**本文内顺序**：**零 → 一 → 一点五 → 三（3.1、3.7）→ 四～七 → 附录**。若只关心「谁调谁」，可直达 **一点五**。

---

## 一、三种时钟：进程、用户回合、`queryLoop` 迭代

读源码时最先要分清：**同一段代码，跑在哪种「时钟」上**。否则会把「启动时注册一次」和「每条用户消息都发生」混在一起。

| 时钟 | 含义 | 和记忆的关系（直觉） |
|------|------|----------------------|
| **进程生命周期** | 从 `setup` / `startBackgroundHousekeeping` 到进程退出 | 决定 **钩子是否注册**、**team 是否 Pull**、**worktree 切换时是否清缓存**。效果多在 **下一轮用户输入** 才显现。 |
| **用户回合** | 一次 `query()` 异步生成器：从 REPL 传入 `messages` 到 **return** | **`startRelevantMemoryPrefetch` 的 `using` 只出现一次**（每句用户话一次），与 `while` 内多少圈无关（```301:304:src/query.ts```）。 |
| **`queryLoop` 迭代** | `query.ts` 里 `while (true)` 的每一圈 | 每圈通常至少 **一次** `callModel`。有 **tool_use** 就 **continue** 再来一圈；**没有**后续 tool 时往往走 **`handleStopHooks`** 然后 **return**（除非 token_budget 等又 `continue`）。 |

主会话里，**`querySource`** 默认是 `getQuerySourceForREPL()` → **`repl_main_thread`**（`utils/promptCategory.ts`）。子代理、SDK 入口会换成别的字符串，后面 **同一套 `queryLoop`** 里分支不同（例如是否写 cache、是否 extract）。

**一句话**：进程时钟管「装不装零件」；用户回合管「这句提示要不要起预取 handle」；迭代时钟管「模型要聊几轮工具才算说完」。

---

## 一点五、主链路：入口、调用链与设计意图

这一节专门回答三个问题：**从用户按回车开始，第一个被调用的导出函数是谁？** **`queryLoop` 里 `callModel` 最终落到哪个实现？** **常见辅助函数各自解决什么问题、为何放在当前位置？**

### 1.5.1 顶层入口（谁发起一次「用户回合」）

| 入口 | 文件 / 符号 | 职责（一句话） |
|------|----------------|----------------|
| **REPL 主循环** | `src/screens/REPL.tsx`（`for await … query({…})`） | 在用户发送后组装 **`systemPrompt`、`userContext`、`systemContext`、`messages`**，调用 **`query()`**；消费生成器 **yield** 更新 UI。 |
| **`query()`** | `src/query.ts` **`export async function* query`**（约 L219 起） | **异步生成器外壳**：解析参数、构造 **`queryLoop`** 所需状态；把 **流式事件 / 消息** **yield** 给 REPL；测试可通过 **`QueryParams.deps`** 注入假的 **`callModel` / microcompact / autocompact**（见 `query/deps.ts` 注释）。 |
| **`queryLoop`** | `src/query.ts` 内部 `async function* queryLoop` | **真正的 `while (true)`**：Phase A 组上下文 → **`deps.callModel`** → Phase B 分支；有 tool 则 **拼接 `state` 并 `continue`**，无 tool 则 **`handleStopHooks`** 等。 |
| **默认 `callModel`** | `query/deps.ts` **`productionDeps().callModel`** | 生产环境等于 **`queryModelWithStreaming`**（`services/api/claude.ts`），即 **流式 API 封装**；内部再调 **`queryModel`** 建请求体、读 SSE。 |

**设计意图**：把 **「对话状态机」**（`queryLoop`）和 **「HTTP 细节」**（`claude.ts`）拆开，**单元测试**只需替换 **`deps.callModel`**，不必 mock 整个网络栈。

### 1.5.2 主调用链（简化，记忆相关加粗）

```text
REPL
  → Promise.all(getSystemPrompt, getUserContext, getSystemContext)
  → buildEffectiveSystemPrompt → query({ systemPrompt, userContext, systemContext, messages, … })

query()  【生成器】
  → queryLoop()

queryLoop()
  → using startRelevantMemoryPrefetch(…)     // 每用户回合一次；dispose 时 abort
  → while (true):
       Phase A:
         getMessagesAfterCompactBoundary → applyToolResultBudget → … microcompact …
         appendSystemContext(systemPrompt, systemContext) → fullSystemPrompt
         autocompactIfNeeded? → 可能替换 messagesForQuery
         deps.callModel({
           messages: prependUserContext(messagesForQuery, userContext),
           systemPrompt: fullSystemPrompt,
           …
         })
              → queryModelWithStreaming → queryModel  【claude.ts】
                   → normalizeMessagesForAPI → ensureToolResultPairing / stripAdvisor / stripExcessMedia
                   → fingerprint → 可选 deferred-tools prepend → system 前插 attribution/CLI
                   → buildSystemPromptBlocks（内含 splitSysPromptPrefix）→ addCacheBreakpoints → … → HTTP

       Phase B:
         void executePostSamplingHooks(…)   // 主循环不 await；Session Memory 等可与后续工具并发
         abort? → return
         await pendingToolUseSummary?
         needsFollowUp?
           是 → runTools / StreamingToolExecutor
                → getAttachmentMessages → 【可选】memory prefetch consume
                → state.messages = concat → continue
           否 → 错误恢复 或 yield* handleStopHooks → return / continue
```

**读链技巧**：在 IDE 里 **从 `deps.callModel` 跳到 `queryModelWithStreaming`**，再从 **`queryModel` 内 `normalizeMessagesForAPI`** 往下看，就是 **「转录 → API 消息」** 的全部变形。

### 1.5.3 拼 prompt 与拼 messages：关键函数分工

| 函数 / 机制 | 文件 | 做什么 | 为何这样设计 |
|-------------|------|--------|----------------|
| **`getSystemPrompt`** | `constants/prompts.ts` | 组装 **多段 system**（含 **`memory` 段** = `loadMemoryPrompt()`）；可走 **proactive/KAIROS** 分支或 **`dynamicSections` 表**。 | **段表**便于产品开关、A/B；**`mcp_instructions` 等标成 uncached** 避免错误缓存（见段注册注释）。 |
| **`systemPromptSection('memory', …)`** | `constants/systemPromptSections.ts` | **按段名缓存** `loadMemoryPrompt()` 结果。 | 避免每条消息都读盘拼大段；与 **`clearSystemPromptSections`** 配对，在 compact / worktree 等场景 **强制失效**。 |
| **`loadMemoryPrompt`** | `memdir/memdir.ts` | 根据 **KAIROS / TEAMMEM / auto** 等开关生成 **说明文字**（不是把每个 `.md` 全文塞进 system）。 | **规则与材料分离**：全文材料走 **`getClaudeMds`** → **`# claudeMd`**，避免 system 无限膨胀。 |
| **`getUserContext`** | `context.ts` | 调用 **`getClaudeMds(filterInjectedMemoryFiles(getMemoryFiles()))`** 等，返回 **扁平对象**（如 `claudeMd`、`currentDate`）。 | REPL 一次算好，**`queryLoop` 只消费**；键名与 **`prependUserContext` 的 `# 标题`** 一一对应。 |
| **`getSystemContext`** | `context.ts` | 提供 **`gitStatus` 等** 键值。 | 与 **项目说明** 分离：git 等 **更适合贴在 system 尾部**（`appendSystemContext`），而不是 user meta。 |
| **`prependUserContext`** | `utils/api.ts` | 把 `userContext` 变成 **一条 meta user**，**不写入** `state.messages`。 | **转录干净**（用户没发这条）；**每轮 API 都带最新 claudeMd**；测试环境可整体跳过。 |
| **`appendSystemContext`** | `utils/api.ts` | 把 `systemContext` 拼进 **system 字符串数组最后一条**。 | **不新增 system 段类型**，实现简单；与 **`getSystemPrompt` 的段列表** 解耦。 |
| **`normalizeMessagesForAPI`** | `utils/messages.ts` | **附件 → user**、**连续 user 合并**、去 virtual、tool 配对修复的 **前置主战场**。 | 转录结构（含 **`AttachmentMessage`**）与 **Anthropic/Bedrock 约束** 不一致，必须 **集中归一化**（见函数内注释：Bedrock 连续 user 等）。 |
| **`getAttachmentMessages`** | `utils/attachments.ts` | 根据 **工具上下文、队列、当前消息** 生成 **计划模式 / 队列 / 文件变更** 等附件。 | **与工具结果解耦**：附件逻辑 **一大坨**，单独模块避免 `query.ts` 爆炸。 |
| **`startRelevantMemoryPrefetch`** | `utils/attachments.ts` | **异步**选题 + 读文件；返回 **带 promise 的 handle**。 | **零等待**：主循环 **不 await** 预取完成；**有 tool 时**再 consume，避免无工具回合塞附件。 |
| **`executePostSamplingHooks`** | `utils/hooks/postSamplingHooks.ts` | 注册方 **注入** 的钩子链；**Session Memory** 在此；**`query.ts` 以 `void` 调用**，主循环 **不等待** 完成。 | **语义位置**：「assistant 已生成、tool 未跑」—— 入参 **不依赖** tool_result；**完成时刻**可与 **`pendingToolUseSummary` / 工具路径** 重叠。 |
| **`handleStopHooks`** | `query/stopHooks.ts` | **回合收尾**：cache、extract、AutoDream、prompt suggestion… | **单入口**便于统一 **bare / agentId / querySource** 门控，避免散落在 `query.ts` 各处。 |

### 1.5.4 Phase A 里几步「压缩/预算」在干什么（与记忆同进程）

下列均在 **`callModel` 之前** 执行，目的都是 **在不超过 API/产品限制的前提下，尽量保留有效上下文**。

| 步骤 | 函数 / 机制 | 职责 | 为何在模型前 |
|------|-------------|------|----------------|
| 切片 | **`getMessagesAfterCompactBoundary`** | 丢掉 **compact 边界之前**的消息，避免模型重复读已折叠历史。 | 压缩后转录仍可能含 **边界元消息**，必须先切再算 token。 |
| 体积 | **`applyToolResultBudget`** | 限制 **tool 结果**在当轮切片里的体积；可与 **cached microcompact** 组合（顺序见 `query.ts` 注释）。 | 防止 **单轮 tool 输出**把窗口撑满，**早于** microcompact 处理更稳。 |
| 微压 | **`microcompact`（deps）** | **`microcompactMessages`**：更轻量的消息缩短。 | **autocompact 之前**先做便宜裁剪，减少触发重型压缩的频率。 |
| 宏压 | **`autocompactIfNeeded`（deps）** | **`autoCompactIfNeeded`**：可能 **整体替换** `messagesForQuery` 为压缩后版本并 **yield** UI 事件。 | 只有仍超长才走 **昂贵路径**；成功后 **blocking limit** 等逻辑会参考「刚压过」跳过（见 ```592:647:src/query.ts``` 注释）。 |
| system | **`appendSystemContext`** | 把 **git 等**拼到 **fullSystemPrompt**。 | **最后拼**：保证与 **本轮** `systemPrompt` 一致，且 **不**混进 `userContext` 的 meta 通道。 |

### 1.5.5 Phase B 里几条路径的「先后顺序」原因

| 步骤 | 函数 | 为何在这个顺序 |
|------|------|----------------|
| **postSampling 先于 tool 分支触发** | **`executePostSamplingHooks`** | 此时 **已有 assistant 最终内容**，且 **尚无** 本轮 `tool_result`；钩子入参语义正确。**但** `query.ts` 用 **`void`** 调用（```1001:1008:src/query.ts```），主循环 **不 await**，故 **Session Memory 等可能在后台仍跑时** 已进入 `pendingToolUseSummary` / **`needsFollowUp` 工具路径** — 不要理解成「摘要写完才跑 tool」。 |
| **abort 早 return** | `query.ts` L1011 起 | 用户 Ctrl+C 等：尽快 **收尾 streaming**、**cleanupComputerUse**，避免继续跑工具或附件。 |
| **`pendingToolUseSummary` 在「本轮流后」** | ```1054:1060:src/query.ts``` | 摘要是 **针对上一轮工具批** 的异步 Haiku；必须在 **进入下一轮 `callModel` 之前** 插入 UI，故放在 **本轮流结束、分支前**。 |
| **附件在工具后** | **`getAttachmentMessages`** | 注释写明：API **不接受 tool_result 与普通 user 交错混乱**；附件作为 **user 侧补充**，必须在 **整批 tool 跑完** 再挂。 |
| **memory consume 在附件循环后** | ```1592:1613:src/query.ts``` | 依赖 **`readFileState`（跨迭代累积）** 过滤已读路径；注释说明 **顺序** 错会导致 **附件被滤空**。 |

### 1.5.6 `handleStopHooks` 内部顺序（`query/stopHooks.ts`）

**`handleStopHooks`** 是 **`export async function* handleStopHooks`**：既 **yield** 给 UI，又在内部 **void** 多个后台任务。典型顺序（以源码为准）：

1. 构造 **`stopHookContext`**（含 **`messagesForQuery + assistantMessages`**，供下游读「本轮可见历史」）。  
2. **`saveCacheSafeParams(createCacheSafeParams(stopHookContext))`** — **仅** `querySource === 'repl_main_thread' || 'sdk'`（```96:98:src/query/stopHooks.ts```）。**设计原因**（注释）：**子代理不能覆盖**主会话参数快照；**`/btw`、SDK `side_question`** 等依赖这份快照，且 **不依赖** prompt suggestion 是否开启。  
3. （`feature('TEMPLATES')` 且 **`CLAUDE_JOB_DIR`** 且主线程且无 **`agentId`**）**`classifyAndWriteState`** — **await** 或 60s 超时。**设计原因**（注释）：**extract / dream 等 fork** 不应污染 job 分类时间线；否则 **`claude list`** 在回合间隙 **读到旧 state**。  
4. **非 `isBareMode()`**：**`executePromptSuggestion`**（可 **void**）；条件满足时 **`void executeExtractMemories`**；**`void executeAutoDream`**（```136:156:src/query/stopHooks.ts```）。**bare 跳过**：脚本 **`-p`** 等不希望 **fork 与子进程抢资源**（注释 L133–135）。  
5. **主线程** **`cleanupComputerUseAfterTurn`** — 注释：**子代理不跑 CU**，若误释放锁会导致主线程 **收不到退出通知** 等。  
6. **`executeStopHooks`** — 用户/产品注册的 **stop hook** 链，可能产生 **blockingErrors**、**preventContinuation** 等，由生成器 **yield** 回 `query.ts`。

### 1.5.7 `queryModel` 内：从归一化到发请求（与 `queryLoop` 的衔接）

**`deps.callModel`** 默认 **`queryModelWithStreaming`**，内部落到 **`queryModel`**（`services/api/claude.ts`）。在 **`normalizeMessagesForAPI`**（```1266:1267:src/services/api/claude.ts```）之后，**按源码顺序**还有：**按模型 strip tool_search 相关字段**（若未启用 tool search）→ **`ensureToolResultPairing`** → **`stripAdvisorBlocks`** → **`stripExcessMediaItems`** → **`computeFingerprintFromMessages`**（在 deferred-tools 等 synthetic prepend **之前**）→ **可选 `<available-deferred-tools>` prepend**（```1330:1344:src/services/api/claude.ts```）→ **对 `systemPrompt` 字符串数组前插** `getAttributionHeader` / `getCLISyspromptPrefix` 等（```1358:1368:src/services/api/claude.ts```）→ **`buildSystemPromptBlocks`**（```1376:1379:src/services/api/claude.ts```；**`splitSysPromptPrefix` 在其内部实现**，约 L3222 起）→ **`addCacheBreakpoints`** → 组最终 **`params`** 发 HTTP（见 ```1699:1728:src/services/api/claude.ts``` 一带）。**设计意图**：把 **「会话层消息模型」** 与 **「具体供应商 API 约束」** 全部收敛在 **`claude.ts`**，**`query.ts` 只传已 prepend 的 `Message[]`**。

---

## 三、源码索引（§3.1）与 API 落点（§3.7）

**「读入两线、磁盘→API 总表、`tengu_moth_copse`、HTTP 三块板、`getUserContext` 调用链、三类存储」** 已收拢到 **[index · 统一梳理](./index.md#统一梳理读入写回与易混对照)**；本节 **不重述**，只保留 **按文件跳转（3.1）** 与 **与行号对照的 API 角色表（3.7）**。

### 3.1 能力与源码入口（总表）

这些能力在 UI 上可能都叫「记忆」，在代码里是 **不同目录、不同函数**。下表用来 **从现象跳到 `src/`**；**词义与读写模型**见 **[index · 统一梳理](./index.md#统一梳理读入写回与易混对照)**。

| 能力 | 用户可见 / 行为概要 | 主要 `src/` |
|------|---------------------|-------------|
| 说明文件 | `CLAUDE.md`、rules、截断聚合 | `utils/claudemd.ts` |
| 跨会话 auto-memory | `memory/`、`MEMORY.md`、回合末 extract | `memdir/*`、`services/extractMemories/*` |
| 相关记忆预取 | 侧路选题 → `relevant_memories` | `utils/attachments.ts`、`query.ts` |
| Session Memory | `session-memory/summary.md` | `services/SessionMemory/*`、`utils/permissions/filesystem.ts` |
| 压缩 | manual/auto、SM compaction | `services/compact/*`、`commands/compact/compact.ts` |
| AutoDream | 多会话整理 | `services/autoDream/*`、`query/stopHooks.ts` |
| 团队记忆 | `memory/team`、Pull/Push | `services/teamMemorySync/*` |
| 子代理记忆 | agent `MEMORY.md` | `tools/AgentTool/agentMemory.ts` |

**说明**：当前对话的 **`messages` 列表**、Plan/Task、通用 **Read/Grep** 也会和「记忆文件」配合，但它们 **不属于** `memdir` 所指的「记忆目录语义」本身。

### 3.7 记忆与上下文在 system 与 user、assistant 中的落点

Anthropic Messages API 的请求体里：**`system`** 是 **单独字段**（`text` 块数组等）；**`messages`** 是 **对话轮**，每条带 **`role: "user"` 或 `"assistant"`**（见 `queryModel` 最终组装的 `params`，```1699:1711:src/services/api/claude.ts```）。下面只谈 **与记忆/项目上下文相关** 的内容 **落在哪一类**；**`tools`** 字段不在此表。

#### 3.7.1 总览表（记忆相关）

| API 位置 | `role`（若有） | 典型内容（记忆/上下文） | 如何进去 |
|----------|----------------|-------------------------|----------|
| **`system[]`** | （无 role，整字段即 system） | **`memory` 段**：`loadMemoryPrompt()`（含 KAIROS/TEAMMEM/auto、**`buildCombinedMemoryPrompt`** 等） | `getSystemPrompt` → `systemPromptSection('memory', …)`，与 `appendSystemContext` 等在 **`query.ts`** 拼成传入 `callModel` 的 **`systemPrompt`**；**`queryModel`** 再 **前插** attribution/CLI 等（```1358:1368:src/services/api/claude.ts```）后调用 **`buildSystemPromptBlocks`**（```1376:1379:src/services/api/claude.ts```；**`splitSysPromptPrefix` 在该函数内部**）得到发往 API 的 **`system[]`** |
| **`system[]`** | — | **其它静态/动态段**：`session_guidance`、`mcp_instructions`、**`buildSearchingPastContextSection`**（Grep 指引，门控 `tengu_coral_fern`）等 | 同 `getSystemPrompt` / `dynamicSections`；与 **memory 段并列**，不是 user |
| **`system[]`** | — | **`appendSystemContext`**：`gitStatus` 等 **键值**拼成 **多行文本**，接在 **system 字符串数组最后一段** | `query.ts` **`fullSystemPrompt = appendSystemContext(…)`**（```449:451:src/query.ts```）后再传入 `callModel` |
| **`system[]`** | — | **产品前缀**：`getAttributionHeader`、`getCLISyspromptPrefix`（及可选 advisor/chrome） | **`queryModel` 内**插在 **原 `systemPrompt` 前**（```1358:1368:src/services/api/claude.ts```） |
| **`messages[]`** | **`user`** | **meta user**：`prependUserContext` → **`# claudeMd`**、**`# currentDate`**、coordinator/proactive 等 **每个 `userContext` 键** | **每轮 `callModel` 前**临时插入；**不**写入 `state.messages`（```659:661:src/query.ts```，```449:474:src/utils/api.ts```） |
| **`messages[]`** | **`user`** | **真人 user**：键盘输入、压缩摘要 user、恢复用 synthetic user 等 | 转录 **`messagesForQuery`** 里原有项；经 **`normalizeMessagesForAPI`** 可能与 meta **合并**成更少条 user（```2187:2198:src/utils/messages.ts```） |
| **`messages[]`** | **`user`** | **`tool_result`**：Read **memory 路径** 时，**文件正文**在 **tool_result.content** | 工具执行 → `query.ts` 压入 `toolResults`（```1395:1400:src/query.ts```） |
| **`messages[]`** | **`user`** | **预取 `relevant_memories`**：展开为 **一条或多条 user**，正文常 **`Memory: <path>:` + 摘要**，外包 `<system-reminder>` | `normalizeAttachmentForAPI` / `relevant_memories` 分支（```3708:3721:src/utils/messages.ts```） |
| **`messages[]`** | **`user`** | **可选** **`<available-deferred-tools>`** | **`queryModel`** 在 fingerprint **之后** prepend 到 `messagesForAPI`（```1330:1344:src/services/api/claude.ts```） |
| **`messages[]`** | **`assistant`** | **模型输出**：`text` / `thinking` / **`tool_use`**（例如 Write `memory/x.md`） | **流式**来自 API；**不是**客户端「填记忆」预写的 assistant 正文（除 error/virtual 等特殊消息类型） |

#### 3.7.2 刻意不放进某一「角色」的

- **`Session Memory` 文件 `summary.md`**：**不**在每条请求里整块塞进 **system**。它先被 **Away / SM compaction / 手动提取函数（`manuallyExtractSessionMemory`）fork** 等逻辑 **读入**，再可能以 **压缩后的 user/assistant 切片** 或 **独立工具可读文件** 形式影响上下文（细节见 **第六节 §6.4**、`sessionMemory.ts`、`awaySummary.ts`）。**不要**把它等同于上表某一固定格。  
- **子代理 `loadAgentMemoryPrompt`**：进 **该子代理自己的 `getSystemPrompt` / system**，**不**进主会话 **`getMemoryFiles()`**；主会话 **user** 里的 **`# claudeMd`** **不含** agent 私有 memory 目录全文（除非预取 **@ agent** 分支把片段当 **user** 附件注入）。

#### 3.7.3 一句话记忆

- **规则、机制、路径说明** → 尽量 **`system`（memory 段等）**。  
- **已加载的 CLAUDE/MEMORY 正文、日期、协调器提示** → **`user`（meta，prepend）**。  
- **某文件当轮全文** → 常见是 **Read → `tool_result`（user）** 或 **预取 → 展开为 user**。  
- **模型说的话、发起的 tool** → **`assistant`**；**写 memory** 也是 **assistant 里 `tool_use`**，由工具层落盘。

---

## 四、单用户回合：从启动到 `handleStopHooks`

这一节回答：**从进程起来，到用户按回车，再到本轮说完**，和记忆相关的代码 **按什么顺序跑**。数字步骤与 **`src/query.ts`** 中 Phase A/B 对齐。**各步「干什么、为何在 `callModel` 前/后」** 已集中到 **一点五节** 的表（§1.5.4、§1.5.5）；这里保持 **与行号对齐的清单**，便于你对照源码搜索。

### 4.1 进程启动时：只注册，多半还不写文件

| 调用 | 行为（记忆相关） |
|------|------------------|
| **`setup.ts`** | 非 bare：**`initSessionMemory`** 只 **注册** postSampling hook，不立刻写 `summary`；**`TEAMMEM`** 时异步 **`startTeamMemoryWatcher`**；会话文件 hooks；worktree `chdir` 后可能 **`clearMemoryFileCaches()`** |
| **`startBackgroundHousekeeping`** | **`feature('EXTRACT_MEMORIES')`** 时 **`initExtractMemories`**；**`initAutoDream`** |
| **`startTeamMemoryWatcher`** | 多门控通过后：**`createSyncState` → `pullTeamMemory`**（写盘可能触发缓存清理）→ **`fs.watch`**；本地改 **debounce Push**；**`notifyTeamMemoryWrite`** 补同一 tick 丢事件 |

直觉：**启动阶段**主要是在 **装钩子、拉 team、初始化 extract 模块**；用户还没说话，**`getUserContext` 不会因为 Session Memory 而多出一整块新逻辑**（要等第一次采样后 hook 才可能写盘）。

### 4.2 REPL 调用 `query()` 之前：三件东西先算好

`src/screens/REPL.tsx` 里 **`Promise.all`** 并行拉 **`getSystemPrompt`、`getUserContext`、`getSystemContext`**。随后 **`userContext`** 会再展开合并：**coordinator** 的附加键、以及（在 proactive 分支下）**终端是否失焦** 等（```2772:2778:src/screens/REPL.tsx```）。最后 **`buildEffectiveSystemPrompt`** 得到传入 `query` 的 **`systemPrompt`**。

**`getSystemPrompt` 的特殊分支**：若 **`feature('PROACTIVE') || feature('KAIROS')` 且 `isProactiveActive()`**，则 **不走**平时的 **`dynamicSections` 表**，而换 **另一段数组**；但其中 **仍包含** **`await loadMemoryPrompt()`**（```466:488:src/constants/prompts.ts```）。若你改了段顺序却看不到效果，先确认是否命中这条分支。

**`CLAUDE_CODE_SIMPLE`**：早退成 **极短单行** system，**没有**标准 **`memory` 段**（```450:453:src/constants/prompts.ts```）。

**标准路径**（非 SIMPLE、非上述 proactive）：静态前缀 + 可选 **`SYSTEM_PROMPT_DYNAMIC_BOUNDARY`** + **`resolveSystemPromptSections(dynamicSections)`**（```560:576:src/constants/prompts.ts```）。**`dynamicSections` 注册顺序**见 ```491:526:src/constants/prompts.ts```：`session_guidance` → **`memory`** → … → **`mcp_instructions`（uncached）** → `scratchpad` → `frc` → `summarize_tool_results` →（条件）若干附加段。

### 4.3 进入 `query()`：`while` 外一次预取，`while` 里多圈对话

```text
using startRelevantMemoryPrefetch(state.messages, …)   // 每【用户回合】一次；离开 query 时 dispose 会 abort
while (true) {
  Phase A … 组好 messagesForQuery → callModel(prependUserContext(…), fullSystemPrompt, …)
  Phase B … void postSampling → 若 abort 则 return → pendingToolUseSummary → 有 tool ?
    是 → 跑工具 → getAttachmentMessages → 可选 memory consume → 拼接 state → continue
    否 → 错误恢复链 或 yield* handleStopHooks → return 或 token_budget continue
}
```

**和磁盘的关系**：**`getUserContext`** 依赖的 **`getMemoryFiles`** 带 **memo**；**`loadMemoryPrompt()`** 直接读目录与开关。Pull、`/memory` UI、compact、worktree 等会 **清缓存或清 system 段**，从而 **下一轮** 看到新内容（第七节）。

### 4.4 Phase A：在呼叫模型之前，上下文可能被「瘦身」多次

下列步骤 **前一步的输出是后一步的输入**；**`messagesForQuery`** 可能被 **截断、压缩、整体替换**。

1. **`yield stream_request_start`**；**`queryTracking`** 递增。  
2. **`getMessagesAfterCompactBoundary(messages)`** — 尊重手动/自动压缩边界。  
3. **`applyToolResultBudget`** — 在 microcompact 之前处理 tool 结果体积（可与 cached microcompact 组合，见 `query.ts` 注释）。  
4. （feature）**`HISTORY_SNIP` / `snipCompactIfNeeded`**。  
5. **`microcompact`**（及 cached MC 相关 pending 编辑）。  
6. （feature）**`CONTEXT_COLLAPSE` / `applyCollapsesIfNeeded`**。  
7. **`fullSystemPrompt = appendSystemContext(systemPrompt, systemContext)`** — 注意 **`userContext` 不在这里**，只在后面的 **prepend**。  
8. **`autocompactIfNeeded`** — 若成功：**yield** 压缩后消息，**`messagesForQuery = buildPostCompactMessages(...)`**，并更新 **autoCompact 追踪 / task 预算** 等。  
9. **`toolUseContext.messages = messagesForQuery`**。  
10. （条件）**blocking limit** — 过长时可能 **yield 错误并 return**；**跳过条件极多**（刚 compact、reactive compact、context collapse、`querySource === 'compact'|'session_memory'` 等），见 ```592:647:src/query.ts``` 起注释。  
11. **`callModel`**：**`prependUserContext(messagesForQuery, userContext)`** + **`queryModel`**（```659:661:src/query.ts```）。

**`queryModel` 侧**（摘要）：**`normalizeMessagesForAPI`**（```1266:1267:src/services/api/claude.ts```）→ **tool_search 相关 strip**（若禁用）→ **`ensureToolResultPairing`** → **`stripAdvisorBlocks`** → **`stripExcessMediaItems`** → **fingerprint** → 可选 **`<available-deferred-tools>`** 块（```1330:1344:src/services/api/claude.ts```）→ **system** 前插 **attribution / CLI 前缀** 等（```1358:1368:src/services/api/claude.ts```）→ **`buildSystemPromptBlocks`**（```1376:1379:src/services/api/claude.ts```）→ **`addCacheBreakpoints`** → 最终 **`messages` / `system` / `tools`**（```1699:1711:src/services/api/claude.ts```）。详见 `claude.ts`。

**`queryModel` 内额外步骤在解决什么**（与记忆弱相关但常一起排障）：

| 环节 | 作用 | 为何需要 |
|------|------|----------|
| **`computeFingerprintFromMessages`** | 在插入 synthetic 消息 **之前** 算指纹 | 归因/计费要对应 **真实用户输入**，不受 deferred-tools 等 **临时 prepend** 干扰（见 `claude.ts` 注释）。 |
| **`ensureToolResultPairing`** | 修 **孤儿 tool_use / tool_result** | resume / remote 会话可能 **缺半边**；不修会直接 **400**。 |
| **`stripAdvisorBlocks`** | 无 beta 时去掉 advisor 块 | API **拒绝**未知块类型。 |
| **`stripExcessMediaItems`** | 裁掉超出上限的 media | API 对 **>100 media** 报错且提示难懂，客户端 **静默丢最旧**。 |
| **`addCacheBreakpoints`** | 插 prompt cache 断点 | 与 **`querySource`、cached MC** 等配合，降低长会话成本（实现细节见 `query.ts` / `claude.ts` 注释）。 |

### 4.5 Phase B：流结束以后，同一迭代内顺序敏感

12. **`void executePostSamplingHooks`**（```999:1008:src/query.ts```）— 传入 **本轮 assistant**，**不含**紧随其后的 **`tool_result`**；**Session Memory** 等钩子 **在 `postSamplingHooks.ts` 内会 await 各 hook**，但 **`query.ts` 不 await 整段**，故 **可能与后续步骤并发**。  
13. **若 abort**：streaming 则 **`getRemainingResults`**，否则 synthetic **`tool_result`**；主线程 **`cleanupComputerUseAfterTurn`**；**return**（```1011:1051:src/query.ts```）。  
14. **`pendingToolUseSummary`**：**await** 并 **yield**（```1054:1060:src/query.ts```）— **早于** `!needsFollowUp` / **`handleStopHooks`** 分支；这是 **上一轮**工具批登记的 promise，在 **本轮流结束后**消化。  
15. **`!needsFollowUp`**：**withheld 413 / media / max_output_tokens** 等恢复链 → 或 **`yield* handleStopHooks`** → 或 **token_budget** 注入后继续 **`continue`** → 否则 **return**。  
16. **`needsFollowUp`**：**`runTools` / `StreamingToolExecutor`** → **`getAttachmentMessages`** → **memory prefetch consume**（```1592:1613:src/query.ts```）→ **skill prefetch collect**（见 §4.6）→ 可选 **`refreshTools`** → **`state.messages = [...messagesForQuery, ...assistantMessages, ...toolResults]`**（```1715:1726:src/query.ts```）→ **`turnCount++`** → **`maxTurns`** 检查 → **`continue`**。

### 4.6 与主链并行、但会改变「下一轮」的东西

| 项 | 说明 | 源码 |
|----|------|------|
| Team watcher | debounce Push；**`notifyTeamMemoryWrite`** | `services/teamMemorySync/watcher.ts` |
| Skill discovery prefetch | **每迭代**在 **`while` 顶** **`startSkillDiscoveryPrefetch`**（```323:335:src/query.ts```）；**`collectSkillDiscoveryPrefetch`** 在 **附件与 memory consume 之后** await（```1617:1627:src/query.ts```） | `query.ts` |
| Task summary | **`feature('BG_SESSIONS')` 且 `!agentId`**：`maybeGenerateTaskSummary` | `query.ts` L1685–1701 |

### 4.7 `handleStopHooks` 与常见「为什么我没看到 X」

| 现象 | 结构原因 |
|------|----------|
| 纯文本收尾 **从不**出现 **`relevant_memories`** | **consume** 写在 **有 tool** 的分支里（```1599:1613:src/query.ts```） |
| **不写 cache 安全参数** | **`saveCacheSafeParams`** 仅 **`querySource === 'repl_main_thread' \|\| 'sdk'`**（```96:98:src/query/stopHooks.ts```） |
| **不 extract** | 需 **`!agentId`**、`feature('EXTRACT_MEMORIES')`、`isExtractModeActive()` 等（```141:152:src/query/stopHooks.ts```）；另有 **`isAutoMemoryEnabled()`**、remote 等在实现深处 |
| **bare** | extract / dream / prompt suggestion 等整段跳过（```133:136:src/query/stopHooks.ts``` 起） |
| **413 / prompt too long** | 常 **先**走压缩 **`continue`**，**避免**在 error 上跑 stopHooks **死循环**（见 `query.ts` 注释） |
| 内置子代理 | **`getQuerySourceForAgent` → `agent:builtin:<type>`**（```22:24:src/utils/promptCategory.ts```） |

### 4.8 示例走读：两轮 `callModel`（术语见 [index · 统一梳理](./index.md#统一梳理读入写回与易混对照)）

**用户只发一句**：「读 `src/foo.ts` 并一句话总结。」

| 步骤 | 概念 | 在干什么 | 用户 / 磁盘 / API |
|------|------|----------|-------------------|
| A | `userContext`、`systemPrompt` | REPL 已并行拉完上下文 | 磁盘未因本步变化；**尚未**调用 API |
| B | 用户回合、**预取 handle** | 进入 **`query()`**，`using` 可能启动侧路 | **无感**；**moth_copse 为 false** 时这里 **不启动预取** |
| C | **`messagesForQuery`、prepend** | **迭代 1** 组请求 | **API messages** 最前多 **meta user**；**转录 `state.messages` 仍无 meta |
| D | **`tool_use`** | 模型选择 Read | UI 出现带 **Read** 的 assistant |
| E | **postSamplingHooks** | 流结束、**尚无** `tool_result` | Session Memory **可能**尝试写 `summary`（常无弹窗） |
| F | **`tool_result`、附件、consume** | 执行工具 → 合成 user → 挂附件 | 转录增加 **user**；**可能**增加 **`AttachmentMessage(relevant_memories)`**；**若本回合从未有 tool，整段 consume 不执行**，预取结果作废 |
| G | **`state` 拼接** | **continue** 进入迭代 2 | 转录已含 **assistant + tool 链 (+ 记忆附件)** |
| H | 再次 prepend、**`callModel`** | **迭代 2** | **再次**在 API 侧最前插 **meta user**（`currentDate` 等可能已变） |
| I | 纯文本 assistant | **无**后续 tool | 用户看到 **总结句** |
| J | **`pendingToolUseSummary`** | **迭代 2** 的 Phase B **开头**（在 **`handleStopHooks` 之前**） | 若迭代 1 登记了摘要 promise，**在此 await**（```1054:1060:src/query.ts```）→ 或许多一条 **工具小结** |
| K | **`handleStopHooks`** | **`!needsFollowUp`** 时收尾 | **可能** cache；**可能**后台 extract；**可能** AutoDream 立即 return |

---

## 五、`messages` 的三份副本与工具轮示意

转录、API、归一化是 **三套不同视角**。混用会导致「我明明在 UI 里没看到那条消息，为什么说发给了模型？」这类困惑。**记忆相关字段最终落在 API 的 `system` 还是 `messages[].role=user|assistant`**，见 **第三节 §3.7**。

### 5.1 三份副本对照

| 副本 | 是否含 **prepend 的 meta user** | 说明 |
|------|----------------------------------|------|
| **`state.messages`（及 REPL 持久化）** | **否** | prepend **只**构造 **临时数组**（```659:661:src/query.ts```） |
| **`callModel` 入参** | **是** | **`isMeta: true`**（```461:472:src/utils/api.ts```）；**`NODE_ENV==='test'`** 或 **空 `userContext`** 则跳过（```453:458:src/utils/api.ts```） |
| **`queryModel` 内 `messagesForAPI`** | **是**（经合并、展开） | **`normalizeMessagesForAPI`**（```1266:1267:src/services/api/claude.ts```）；**`attachment` → user**（```2269:2290:src/utils/messages.ts```）；**连续 user 可合并**（```2187:2198:src/utils/messages.ts```） |

**顶层类型**：**`UserMessage` / `AssistantMessage`**（```460:522:src/utils/messages.ts```）；**`AttachmentMessage`** 由 **`createAttachmentMessage`**（```3197:3205:src/utils/attachments.ts```）。

### 5.2 `prependUserContext` 与 `appendSystemContext` 示意

**prepend**：把 **`userContext`** 的每个键变成 **`# 键名\n值`**，包进 **`<system-reminder>`**（```463:469:src/utils/api.ts```）。若 `userContext = { claudeMd: '# Project\n…', currentDate: "Today's date is 2026-04-06." }`：

```text
<system-reminder>
As you answer the user's questions, you can use the following context:
# claudeMd
# Project
…（CLAUDE + MEMORY 聚合，可被截断）

# currentDate
Today's date is 2026-04-06.

      IMPORTANT: this context may or may not be relevant to your tasks. …
</system-reminder>
```

**append**：`systemContext = { gitStatus: 'On branch main\n…' }` → system 数组 **最后一段字符串** 末尾出现多行 **`gitStatus: On branch main\n…`**（```437:446:src/utils/api.ts```）。

### 5.3 工具轮后 `toolResults` 里可能有什么

1. **工具执行流**：**`normalizeMessagesForAPI([update.message], tools).filter(m => m.type === 'user')`** 压入（```1395:1400:src/query.ts```）— 典型为 **`tool_result`** 块。  
2. **`getAttachmentMessages`**：**`yield createAttachmentMessage`**，再 **push**（```1580:1590:src/query.ts```）— 计划模式、队列通知、`edited_text_file` 等视状态而定。  
3. **预取 consume**：**`filterDuplicateMemoryAttachments`**（顺序敏感：避免 readFileState 把附件滤空）后 **`createAttachmentMessage`**；展开时 **`header + "\n\n" + content`** + **`wrapInSystemReminder`**（```3097:3098:src/utils/messages.ts```，```3708:3721:src/utils/messages.ts```）。

**下一轮 `state`**（```1715:1726:src/query.ts```）：

```text
state.messages = [...messagesForQuery, ...assistantMessages, ...toolResults]
```

**转录里最小工具轮形状（示意）**：

```text
{ type: 'assistant', message: { role: 'assistant', content: [
  { type: 'tool_use', id: 'toolu_01ABC', name: 'Read', input: { file_path: '…/src/foo.ts' } }
]}}
{ type: 'user', message: { role: 'user', content: [
  { type: 'tool_result', tool_use_id: 'toolu_01ABC', content: '…' }
]}}
{ type: 'attachment', attachment: { type: 'relevant_memories', memories: [ … ] }}  // 仅预取+consume 成功时
```

**进 API 时**：**`AttachmentMessage`** 被拆掉，变成 **普通 user** 文本（常带 `<system-reminder>`）。

### 5.4 `yield` 与 `state.messages`

**`query()`** 会向 UI **yield** 流式 token、assistant 片段、**`AttachmentMessage`**、**`ToolUseSummaryMessage`** 等。**权威顺序与条数**以 **`state.messages` 的拼接规则**为准；**不要**假设 yield 顺序与数组下标一一对应。

---

## 六、子系统：模型怎么「读到」、系统怎么「写回」

### 6.1 读入模型的通道（汇总）

**通道与规则/材料分拆**见 **[index · 统一梳理 · 读入](./index.md#读入规则线system与材料线meta-user)**。下表 **仅标源码文件**，便于从本文跳进仓库：

| 通道 | 主要 `src/` |
|------|-------------|
| System **`memory` 段** | `loadMemoryPrompt()`（`memdir/memdir.ts`）；段注册 `constants/prompts.ts` |
| **`# claudeMd` 等** | `prependUserContext`（`utils/api.ts`）← `getUserContext`（`context.ts`） |
| **`relevant_memories`** | `attachments.ts` consume + `normalizeMessagesForAPI`（`utils/messages.ts`） |
| Grep 指引 | `buildSearchingPastContextSection`（门控 `tengu_coral_fern`）；**API 落点**见 **§3.7** |
| 工具 **Read** | 任意路径 → **tool_result** |

**`loadMemoryPrompt` 注释**：**日更日志（KAIROS）与 team 合并提示** **不组合** — 排障时若发现「只应出现一种文案」，先查开关组合。

### 6.2 相关记忆预取：何时启动、扫哪、何时塞进转录

**启动条件**（并列，全满足才跑，```2361:2382:src/utils/attachments.ts```）：**`isAutoMemoryEnabled()`**、**`tengu_moth_copse === true`**、存在 **最后一条非 meta user**、文本 **含空白**（纯单词不预取）、**`collectSurfacedMemories.totalBytes < MAX_SESSION_BYTES`**（**`60 * 1024`**，```279:288:src/utils/attachments.ts```）。

**目录**：用户 **@ 提及 agent** 且该 agent **配置了 `memory`** → 只扫 **`getAgentMemoryDir`**；否则 **`[getAutoMemPath()]`**（```2200:2209:src/utils/attachments.ts```）。多目录结果 flat 后 **`slice(0, 5)`**（```2227:2230:src/utils/attachments.ts```）。单文件读：**`MAX_MEMORY_BYTES = 4096`**、**`MAX_MEMORY_LINES = 200`**（同文件）。

**consume**：**仅**在 **有 tool 的迭代**末尾；**`consumedOnIteration`** 保证 **每用户回合最多 consume 一次**（```1592:1613:src/query.ts```）。

### 6.3 写回磁盘（与 index 对齐）

**四条路径**（含 **Session Memory**）的定义见 **[index · 写回](./index.md#写回磁盘四条与读入增强不写盘)**。本节只强调 **跨会话 auto-memory** 的 **A/B/C** 与实现锚点：

| 路径 | 触发 |
|------|------|
| **A** 主会话 | **Write/Edit** 落在 **`isAutoMemPath`** → **`hasMemoryWritesSince`** → extract **可整段跳过** |
| **B** extract | **`handleStopHooks` → `executeExtractMemories` → `runForkedAgent`**，**`maxTurns: 5`**（`extractMemories.ts`） |
| **C** AutoDream | **`void executeAutoDream`**，**`isGateOpen()`** 门控（见 [04](./04-autodream.md)） |

进程退出路径上 **`drainPendingExtraction`** 等避免 **extract 子进程被掐断**（`extractMemories.ts`、print 路径注释）。

### 6.4 Session Memory

**注册**（```357:375:src/services/SessionMemory/sessionMemory.ts```）：**remote** → return；**未开 autoCompact** → return；否则 **`registerPostSamplingHook(extractSessionMemory)`**。**bare** 下 **`setup`** 不注册。

**写**：**postSampling**；另有 **`manuallyExtractSessionMemory`** 可绕阈值手动触发。当前仓库 **`src/commands/summary/index.js`** 是禁用 stub，因此不应把 `/summary` 视为可用命令入口。**读**：**Away**（`awaySummary.ts`，如 **`RECENT_MESSAGE_WINDOW`** 等）。**压缩**：**`trySessionMemoryCompaction`**；**`/compact`** 无自定义说明时 **先尝试** SM（`compact.ts`、`autoCompact.ts`）。目录权限 **0o700**、文件 **0o600**（`sessionMemory.ts` L190、L198、L205）。

### 6.5 团队、子代理、Cowork

**团队**：**`pullTeamMemory`** → **`memory/team/**`** → **`getMemoryFiles` / `getClaudeMds`**；**`TEAMMEM` ∧ `isTeamMemoryEnabled()`** 时 **`buildCombinedMemoryPrompt`**（`teamMemPrompts.ts`）；本地 watcher **debounce Push**。

**磁盘示意**：

```text
<getAutoMemPath()>/
  MEMORY.md
  *.md
  team/
    MEMORY.md
    …
```

**子代理**：**`loadAgentMemoryPrompt`**；**不**混入主会话 **`getMemoryFiles`**；预取目录逻辑见 §6.2。

**Cowork**：**`CLAUDE_COWORK_MEMORY_PATH_OVERRIDE`** **不展开 `~`**（`paths.ts`）；**`QueryEngine`**：**`customPrompt && hasAutoMemPathOverride()`** 时追加 **`loadMemoryPrompt()`**（```316:324:src/QueryEngine.ts```）；**`CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES`** 传入 `memdir/memdir.ts` 各 builder。

---

## 七、缓存、场景对照与运行边界

### 7.1 缓存失效（为什么「文件改了模型还像没看见」）

| 触发 | 调用 |
|------|------|
| Pull 写 team | **`clearMemoryFileCaches`** |
| compact 收尾 | **`resetGetMemoryFilesCache('compact')`** 等；**`clearSystemPromptSections`**（```62:62:src/services/compact/postCompactCleanup.ts```） |
| `/memory` UI 保存 | **`clearMemoryFileCaches`** |
| worktree / resume | **`clearMemoryFileCaches` + `clearSystemPromptSections`** |
| clear caches 命令 | **`resetGetMemoryFilesCache('session_start')`**（```84:84:src/commands/clear/caches.ts```） |
| ant 内部仓 | **`clearSystemPromptSections`**（```351:356:src/setup.ts```） |

**要点**：**`clearMemoryFileCaches`**（影响 **`getMemoryFiles` / `getUserContext` memo**）与 **`systemPromptSection('memory')` 的段缓存** **是两套东西**。只清前者，**system 里的 `loadMemoryPrompt` 结果** 可能仍是旧的，直到 **`clearSystemPromptSections`**。

### 7.2 场景矩阵（谁在写、存哪、模型从哪读）

| 场景 | 写入 | 磁盘 | 模型侧 |
|------|------|------|--------|
| 项目说明 | 人 | `CLAUDE.md` 等 | **`# claudeMd`** |
| 私域笔记 | 主会话 / extract / dream | `memory/*`、`MEMORY.md` | **`# claudeMd`** + 可选预取附件 |
| 团队 | 人 / 主会话 / extract；Pull | `memory/team/*` | **combined prompt** + **`claudeMd`** |
| 本会话摘要 | postSampling / `manuallyExtractSessionMemory`（当前无 `/summary` 命令入口） | `session-memory/summary.md` | Away / SM compaction；**不进** **`getMemoryFiles`** |

### 7.3 运行边界（一句话）

- **`agentId`**：extract、AutoDream **不跑**；**`saveCacheSafeParams`** 只看 **`querySource`** 是否 **repl/sdk**。  
- **bare / SIMPLE**：system 段与 stopHooks 行为见 **§4.2、§4.7**。  
- **remote 且无 `CLAUDE_CODE_REMOTE_MEMORY_DIR`**：**`isAutoMemoryEnabled()` false** → auto-memory 整条链路关闭（`paths.ts`、02）。

### 7.4 一日时间线（把概念落到「什么时候发生什么」）

| 时刻 | 事件 | 涉及概念 | 可见结果 |
|------|------|----------|----------|
| 上午 | 人保存根目录 **`CLAUDE.md`**（写了 `pnpm test`） | 说明文件 → **`# claudeMd`** | **下一条消息**起 meta user 里出现该段 |
| 中午 | 主模型 **Write** **`memory/ci.md`** | 路径 **A** | 磁盘立刻有文件；回合末 **extract 常被跳过** |
| 下午 | 只口头说「记下发布流程」，**无**写盘 tool | 路径 **B：extract** | 用户只见回复；**后台**可能新建 **`memory/release.md`** |
| 傍晚 | 开 **TEAMMEM**，Pull 成功 | **Team memory** | **`memory/team/*.md`**；缓存清理后 **system / claudeMd** 更新 |
| 夜间 | 长对话 + **autoCompact** + Session Memory | **compact + postSampling** | **转录**变短；**`summary.md`** 可能变长；**prepend 仍可**带 `claudeMd`（除非 bare/禁用） |

---

## 附录 A：源码索引

| 关切 | `src/` |
|------|--------|
| 路径、`isAutoMemoryEnabled` | `memdir/paths.ts` |
| `loadMemoryPrompt` | `memdir/memdir.ts` |
| `getMemoryFiles`、`filterInjectedMemoryFiles` | `utils/claudemd.ts` |
| `getUserContext`、`getSystemContext` | `context.ts` |
| `prependUserContext`、`appendSystemContext` | `utils/api.ts` |
| `getSystemPrompt` | `constants/prompts.ts` |
| `systemPromptSection` | `constants/systemPromptSections.ts` |
| `queryLoop`、consume | `query.ts` |
| `queryModel` | `services/api/claude.ts` |
| `normalizeMessagesForAPI` | `utils/messages.ts` |
| `postSamplingHooks` | `utils/hooks/postSamplingHooks.ts` |
| `handleStopHooks` | `query/stopHooks.ts` |
| extract | `services/extractMemories/extractMemories.ts` |
| Session Memory | `services/SessionMemory/sessionMemory.ts` |
| Team | `services/teamMemorySync/index.ts`、`watcher.ts` |
| 启动 | `setup.ts`、`utils/backgroundHousekeeping.ts` |
| 子代理 memory | `tools/AgentTool/agentMemory.ts` |
| SDK | `QueryEngine.ts` |

---

## 附录 B：设计取舍与反事实

| 设计 | 摘要 | 为何这样（意图） | 线索 |
|------|------|------------------|------|
| 预取在 `while` 外 | 同一用户句不重复侧路 | **用户一句**可能触发 **多圈 tool**；预取若跟迭代，会对侧路 **重复请求** | `query.ts` 注释 |
| consume 在 tool 后 | 与附件批、下一轮 `messages` 顺序一致 | API **禁止** tool_result 与用户附件 **乱序交错**；附件依赖 **整批 tool 已完成** | `query.ts` |
| `filterDuplicateMemoryAttachments` 顺序 | 防 **readFileState** 自滤空 | **先** filter **再**依赖已读集合，否则 **已 Read 的路径全被标重复 → 附件为空** | `query.ts` / `attachments.ts` 注释 |
| extract vs 主写 | 互斥 + 游标 | 主会话已写盘则 **不必再 fork** 重复提炼；省资源、减冲突 | `extractMemories`、`hasMemoryWritesSince` |
| Session Memory 依赖 autoCompact | 产品上与「可压缩长会话」绑定 | 无自动压缩的长会话 **不应**高频 fork 写 summary | ```359:370:src/services/SessionMemory/sessionMemory.ts``` |
| `MAX_SESSION_BYTES` | 控制 **多轮累计** 注入量 | 防止 **多轮 `relevant_memories`** 把上下文 **撑爆** | ```279:288:src/utils/attachments.ts``` |
| **`QueryDeps.callModel`** | 测试注入假模型 | **状态机**（`queryLoop`）与 **HTTP**（`claude.ts`）分离，减少 spy 面 | `query/deps.ts` 注释 |

**反事实**：若预取在 **每一迭代** 启动 → 同一句用户输入会对侧路 **重复问多次**；若 **先**更新 readFileState **再** `filterDuplicateMemoryAttachments` → 模型已读过的路径在附件里 **全部被标已读 → 附件变空**。

---

### 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · **02 场景与流程（本文）** · [03 实现原理](./03-implementation.md) · [04 AutoDream](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · [06 外部资料](./06-external-reading.md)
