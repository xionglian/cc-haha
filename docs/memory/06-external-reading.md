# 外部文章、社区讨论与源码对照

> 官方文档之外，知乎专栏、安全报道、个人博客会用自己的词描述 Claude Code 的「记忆」。**社区文章不是接口规格**；产品行为以 [Anthropic 文档](https://docs.anthropic.com/en/docs/claude-code/memory)、[本仓库 index](./index.md) 与 **`src/**` 源码**为准。  
> 本文合并了原先分散的「泄漏叙事 / 知乎 / 博客消化」三篇，避免同一说法在多篇里互相打架。**全系阅读顺序**见 [00-reading-guide.md](./00-reading-guide.md)。

---

## 一、信息来源该怎么用

| 来源 | 性质 | 建议 |
|------|------|------|
| [Anthropic · Memory](https://docs.anthropic.com/en/docs/claude-code/memory) | 官方用户文档 | 路径、`@` 深度、两轨描述等 **以官网为准** |
| npm **source map 泄漏**相关报道 | 第三方安全/技术新闻 | 可作架构直觉；**细节必须对照源码** |
| 知乎专栏、掘金、个人博客 | 二手解读或经验文 | 区分「产品向 Claude」与「Claude Code CLI」；见下文误读表 |
| 本仓库 `src/**` | 实现真值 | 门控、默认值、某功能是否注册，以检出代码为准 |

---

## 二、官方「两轨」与仓库增量（详述见 index）

官方强调 **CLAUDE.md**（人写）与 **Auto memory**（模型写）；**MEMORY.md** 索引侧注入与双上限见源码 `truncateEntrypointContent`。

**本仓库相对官方的增量**（Session Memory、compact、AutoDream、TEAMMEM、子代理 memory、`tengu_moth_copse` 侧路预取、KAIROS 等）的 **统一列表与读写模型** 见 [index.md](./index.md) 中的 **「单一概念地图」** 与 **「统一梳理」** 两节。本文 **不重复**展开。

---

## 三、第三方「三层记忆」叙事（映射表在 index）

多篇泄漏/架构文用「三层」概括 — **不是三个磁盘目录**；与代码的对应关系 **只**在 [index · 统一梳理 · 社区三层](./index.md#社区三层记忆叙事与本仓库) 维护。**第 2 层（侧路预取）默认构建未必启用**；细节同节。

---

## 四、中文社区常见误读（速查）

| 常见说法 | 更贴近源码的表述 |
|----------|------------------|
| 「Claude Code **开源**了」 | 多指 **source map 泄漏**；非 Anthropic 主动开源发布 |
| 「三层记忆 = 三个目录」 | 见 [index · 社区三层叙事](./index.md#社区三层记忆叙事与本仓库)；是**叙事分层**，不是三个固定路径 |
| 「记忆都在 MEMORY.md」 | **索引**在 `MEMORY.md`；正文多在 **主题 `.md`**；**CLAUDE.md** 是另一套 |
| 「自动记忆 = 向量 RAG」 | 侧路是 **manifest + JSON schema 选题**，不是通用向量库 |
| 「KAIROS = AutoDream」 | **相关但不等价**：KAIROS 走 **日更日志**；**KAIROS active 时 AutoDream 关闭** |
| 「不同 git worktree 不同记忆目录」 | **`findCanonicalGitRoot`**：同一仓库多 worktree **共享**同一 auto-memory（`paths.ts`） |
| 「每轮都会侧路检索」 | 需 **`tengu_moth_copse === true`** 才会 `startRelevantMemoryPrefetch`；默认常 **不** 跑 |

---

## 五、知乎专栏示例（泄漏与 Kairos 叙事）

**来源**：[刚刚，Claude Code开源了！51万行代码… - 知乎专栏](https://zhuanlan.zhihu.com/p/2022592905689200225)（2026-04 量级，转载/导读风格）。

| 专栏表述 | 与 cc-haha 对照 |
|----------|-----------------|
| npm 包中巨大 `cli.js.map` 导致 TS 源码可还原 | 与英文技术报道一致；属**供应链/发布事故**叙事，非授权开源 |
| 规模「约 51 万行」等 | 社区估算；以你本地树为准 |
| 代号 **Kairos**、后台记忆整合 | 源码有 **`feature('KAIROS')`**、日更路径、`buildAssistantDailyLogPrompt`；**磁盘整理**对应 **AutoDream**，且 KAIROS active 时 AutoDream **被门控关掉** |
| **Buddy** 等彩蛋 | 与记忆主线无关，仅说明「泄漏文」会夹带周边特性 |

**延伸阅读（链接级）**：

- [claude code 使用感受如何？- 知乎](https://www.zhihu.com/question/1945503640539333416) — 主观体验，需自行核对版本  
- [ChatGPT VS Claude，Agent 记忆… - 知乎专栏](https://zhuanlan.zhihu.com/p/2014298301894255201) — 多指 **网页 Claude**，勿与 `findRelevantMemories` 实现一一对照  
- 知识铺等镜像站 — 版本与路径易滞后，以官方 + [01](./01-usage-guide.md) 为准  

---

## 六、中英文博客核对摘要

### 6.1 来源一览

| 来源 | 类型 | 与记忆相关的核心论点 |
|------|------|----------------------|
| [db0.ai · How Claude Code memory actually works](https://db0.ai/blog/how-claude-code-memory-works) | 英文，基于源码阅读 | 两轨、四类 `type`、200 行/25KB、侧路最多 5、extract / Session Memory / AutoDream、附件侧字节上限等 |
| [掘金 · Claude Code 的记忆体系](https://juejin.cn/post/7613714661373149227) | 中文，偏官方复述 | 作用域、`@`、worktree 共享、关闭方式、`/memory`；流程图教学向 |
| [Ian Paterson · Claude Code Memory Architecture](https://ianlpaterson.com/blog/claude-code-memory-architecture/) | 英文实践长文 | **自定义**工作流（`/project`、`/flush`、cron 等），**不是** stock 行为全集 |
| [ClaudeFast · Auto Memory](https://claudefa.st/blog/guide/mechanics/auto-memory) | 英文指南 | 两轨 + Session Memory；**误称 worktree 各用各的记忆目录**（与 `findCanonicalGitRoot` 冲突） |

### 6.2 与 cc-haha 一致、可当作共识的要点

- 跨会话 **CLAUDE.md 体系** vs **`~/.claude/projects/.../memory/`**。  
- **`MEMORY.md`** 索引；**200 行 + 25,000 字节**双上限。  
- 主题文件 frontmatter；**四类** `user` / `feedback` / `project` / `reference`。  
- 扫描最多 **200** 个 `.md`（按 mtime）；侧路选题 **最多 5**（在预取路径启用时）。  
- extract：fork、`maxTurns: 5`、`createAutoMemCanUseTool`、主会话已写则跳过。  
- Session Memory 与 auto-memory **不同**；默认阈值见 `sessionMemoryUtils.ts`。  
- AutoDream：**约 24h + 5 会话**、`.consolidate-lock`、四阶段（见 [04-autodream.md](./04-autodream.md)）。

### 6.3 博客常见不精确之处

| 说法 | 更精确 |
|------|--------|
| 「`MEMORY.md` 打进系统提示」 | 见 [index · 统一梳理](./index.md#统一梳理读入写回与易混对照)：索引正文多在 **`# claudeMd`（meta user）**；`loadMemoryPrompt()` 为 **规则线** |
| 「按需主题 = RAG」 | 固定流水线：**manifest + 侧路模型选路径** |
| 「CLAUDE.md 无论多长都全量」 | 有 **`MAX_MEMORY_CHARACTER_COUNT`** 等；应理解为「不按 MEMORY.md 那种 200 行方式截 CLAUDE」，而非无上限 |

### 6.4 Ian Paterson 长文怎么引用

文中 **Always loaded / Daily logs / On demand** 四层、自定义命令与外部工具同步等，是**个人工程化方法论**。与 stock 重合部分：利用 `MEMORY.md`、compact、官方 primitive。**不属于**上游默认行为的部分应标明为作者自建流程。

---

## 七、从文章里仍可采纳的实践建议

1. **规则进 CLAUDE.md，习得进 auto-memory**；重要规范评审后写入说明文件。  
2. **保持 `MEMORY.md` 当索引**：单行指针，细节下放主题文件，避免双上限截断。  
3. **`description` 写清楚**：侧路 manifest 依赖描述；模糊则不易被选中（在预取启用时）。  
4. **长会话**：Session Memory + compact；**跨会话**：auto-memory +（可选）AutoDream。  
5. **CI/自动化**：`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` 关闭累积笔记。

---

## 八、参考文献（记忆主题）

- https://docs.anthropic.com/en/docs/claude-code/memory  
- https://docs.anthropic.com/zh-CN/docs/claude-code/memory  
- https://db0.ai/blog/how-claude-code-memory-works  
- https://juejin.cn/post/7613714661373149227  
- https://ianlpaterson.com/blog/claude-code-memory-architecture/  
- https://claudefa.st/blog/guide/mechanics/auto-memory  
- https://zhuanlan.zhihu.com/p/2022592905689200225  
- 英文架构解读示例：[512K lines / three-layer narrative](https://ofox.ai/blog/claude-code-source-leak-what-512k-lines-reveal-2026/)（请对照源码筛选）

---

### 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream](./04-autodream.md) · [05 竞品对比](./05-competitive-comparison.md) · **06 外部资料（本文）**
