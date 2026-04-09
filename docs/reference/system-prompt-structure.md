# 系统提示词结构说明

本文档说明 [system-prompt-dump.md](./system-prompt-dump.md) 中全文可划分为哪些**语义块**、各自作用，以及与实现的对应关系。快照仅反映某次 CLI 导出时的拼接结果；**权威定义**仍以 `src/constants/prompts.ts` 及记忆相关模块为准。

## 如何重新导出纯文本

```bash
source ~/.bashrc
cd /path/to/cc-haha
./bin/claude-haha --dump-system-prompt > /tmp/system-prompt.txt
# 将 /tmp/system-prompt.txt 全文粘贴进 docs/reference/system-prompt-dump.md，
# 并包在单独一行的 ~~~text 与 ~~~ 之间（正文含 ``` 时用 ~~~ 作外层围栏）。
```

当前仓库中 `system-prompt-dump.md` 仅含一段 `~~~text` 围栏内的正文，便于在 VitePress 中阅读。`bin/claude-haha` 在首参为 `--dump-system-prompt` 时会 `unset CI`，避免 `CI=true` 下无密钥时的鉴权抛错。

---

## 结构总览（按阅读顺序）

| 序号 | 区块（按文中标题/标志） | 作用摘要 |
|------|-------------------------|----------|
| 1 | 开篇角色与全局约束 | 定义「软件工程向交互助手」身份；安全测试边界；禁止随意编造 URL。 |
| 2 | `# System` | 与用户可见输出、工具权限模式、`<system-reminder>` 等标签、注入风险、hooks、上下文压缩之间的关系。 |
| 3 | `# Doing tasks` | 任务理解方式、读改代码纪律、安全编码、反对过度工程与无效防御性代码等。 |
| 4 | `# Executing actions with care` | 可逆/影响面；需用户确认的敏感操作清单；遇到障碍时的谨慎原则。 |
| 5 | `# Using your tools` | 优先专用工具（Read/Edit/Write/Glob/Grep）而非 Bash；并行与串行工具调用规则。 |
| 6 | `# Tone and style` | 语气、emoji、代码/GitHub 引用格式、工具调用前标点习惯。 |
| 7 | `# Output efficiency` | 对用户可见文字的简洁性要求（与代码/工具调用无关）。 |
| 8 | `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` | **分隔符**：此前多为相对稳定块，此后多为更易随会话/配置变化的块；源码中用于缓存与上下文分析（见 `SYSTEM_PROMPT_DYNAMIC_BOUNDARY`）。 |
| 9 | `# auto memory` 及下属小节 | 文件化记忆系统路径、四类记忆（user / feedback / project / reference）、禁止写入内容、`MEMORY.md` 索引规则、读取前校验与 Plan/Task 分工。 |
| 10 | `# Environment` | 当前工作目录、是否 git 仓库、平台与 Shell、模型别名说明、Claude Code 产品形态、Fast 模式说明、工具结果可能被清理的提醒。 |

---

## 分块细读

### 1. 开篇角色与全局约束

- **角色**：面向软件工程任务的交互式代理，依赖下文指令与工具。
- **安全**：在授权场景下协助安全测试/CTF/教学；拒绝明显恶意用途；双用途工具需有明确授权语境。
- **URL**：非编程帮助目的不得随意生成或猜测 URL（可使用用户或本地文件提供的 URL）。

### 2. `# System`

说明「助手—用户—工具—系统」边界：哪些文本对用户可见、权限拦截时如何调整策略、系统标签与外部数据的可信度、hooks 的反馈视同用户、长对话压缩等。本质是**运行时交互模型**，而非具体业务指令。

### 3. `# Doing tasks`

把模糊指令落到当前仓库与工程实践：先读后改、少造文件、不给时间预估、失败时诊断再重试、安全编码、**严格按需修改**（不顺带重构/加注释/加无效校验等）。与 Claude Code「代理做具体工程」的产品定位一致。

### 4. `# Executing actions with care`

区分本地可逆操作与高风险操作（删除、强推、影响他人可见状态、上传到第三方站点等），默认先沟通再执行；用户或 `CLAUDE.md` 等持久授权可放宽，但单次批准不自动外推到所有场景。

### 5. `# Using your tools`

工具选用优先级与并行化策略，减少「用 Bash 模拟专用工具」带来的可观测性与一致性问题。

### 6. `# Tone and style` 与 7. `# Output efficiency`

前者偏**格式与习惯**（链接、issue 引用、工具调用前文风）；后者偏**对用户自然语言输出的长度与结构**，明确不约束代码与 tool 调用块。

### 8. 动态边界标记

字面量 `__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__` 在实现中作为**占位段**，用于在启用全局缓存等作用域时插入边界，便于在 API/分析逻辑中跳过或分段（参见 `src/constants/prompts.ts` 与 `src/utils/api.ts`、`src/utils/analyzeContext.ts`）。导出快照里可能单独成行出现。

### 9. `# auto memory` 整块

与 **Auto Memory / 记忆目录** 强相关：路径随项目变化；XML 风格的 `<types>` 描述四类记忆；明确**不应**写入记忆的内容（可从代码/git/CLAUDE.md 得到的信息等）；`MEMORY.md` 与独立 `.md` 记忆文件的分工；使用前应用 grep/读文件校验时效；与 Plan、Task 等其它持久化手段的分工。

### 10. `# Environment`

**强依赖当前机器与配置**：工作目录、git、OS、Shell、当前模型名、Claude 产品线说明等。换目录、换模型或换版本后重新导出，此段会与正文其它静态感较强的段落一起变化，属于**会话/环境快照**，不宜当作跨环境不变的「规范」。

---

## 与源码的对应关系（便于深入）

- 主拼装入口：`getSystemPrompt`（`src/constants/prompts.ts`）。
- 输出效率、语气等段落常随 `USER_TYPE`、`CLAUDE_CODE_SIMPLE` 等环境或设置切换变体。
- 记忆大段通常来自 `loadMemoryPrompt` / memdir 相关实现，而非全部写死在单一字符串中。
- 边界常量：`SYSTEM_PROMPT_DYNAMIC_BOUNDARY`。

若某次导出与上述分块不完全一致（例如多了一段 MCP 说明或语言段），多半是功能开关或配置不同导致的**动态段落**差异，可对照当时 `getSystemPrompt` 的分支与 `feature()` 门控排查。
