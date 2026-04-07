# 与其它产品「记忆」实现的对比

> 本节做**架构层面对比**，帮助理解 Claude Code / cc-haha 的选择与取舍。竞品细节随版本变化，**以下对 Cursor、Copilot、ChatGPT 等的描述是概括性、非内部实现审计**；若与某产品更新冲突，以对方官方说明为准。  
> 本仓库行为仍以 [03-implementation.md](./03-implementation.md) 与本地源码为准。概念地图见 [index.md](./index.md)；**阅读顺序**见 [00-reading-guide.md](./00-reading-guide.md)。

---

## 对比时先问的三个问题

1. **记忆挂在哪**：用户设备上的文件、IDE 配置、厂商服务器、还是混合？  
2. **谁写**：只有用户写、只有模型写、还是双轨？  
3. **怎么检索进上下文**：全量塞、按规则切片、向量检索、还是「侧路模型 + manifest」？

Claude Code 系方案的答案大致是：**本地/可配置路径上的 Markdown** + **人写 CLAUDE.md 与模型写 memory 双轨** + **索引进 `claudeMd` + 可选侧路选题附件**（受 **GrowthBook** 等门控）。

---

## 与几类常见方案对照

### A. 网页端 Claude / ChatGPT「记忆」

| 维度 | 网页产品（概括） | Claude Code / cc-haha |
|------|------------------|----------------------|
| 存储形态 | 多为**账户级**、服务端托管，用户可见摘要或条目列表 | **按项目（Git 根）**落在 `~/.claude/projects/.../memory/`，**纯文本可编辑** |
| 与代码库绑定 | 弱绑定（同账户多对话共享） | **强绑定**同一 canonical repo（多 worktree 常共享一目录） |
| 检索方式 | 产品内部策略，不透明 | **manifest（描述+类型）+ 侧路模型 JSON 选题**（非通用向量库）；默认未必开启预取 |
| 合规 / 审计 | 依赖云厂商与设置 | **可关**（`CLAUDE_CODE_DISABLE_AUTO_MEMORY` 等）、**可 CI 禁用**、团队文件可走密钥扫描后同步 |

**含义**：网页记忆适合「你是谁、偏好什么」的**账户画像**；Claude Code 记忆更偏**项目协作事实 + 可版本化协作边界**（与 CLAUDE.md 分工）。

### B. Cursor 等「Rules + Docs」型 IDE AI

| 维度 | Cursor 类（概括） | Claude Code / cc-haha |
|------|-------------------|----------------------|
| 规则入口 | **Rules、Notepads、项目文档索引**等（名称与能力随版本变） | **CLAUDE.md 栈 + rules 目录** + 可选 **@** 包含 |
| 自动从对话沉淀 | 有产品化「记一笔」能力，形态随版本调整 | **extractMemories** 回合末 fork **自动**扫描写入；**AutoDream** 周期性整理 |
| 索引与 RAG | 常强调 **@codebase / 语义索引** 与文档 | 记忆侧**不是**典型 embedding RAG；代码理解仍靠 **Read/Grep** 与上下文 |
| 团队 | 商业版工作区规则、共享配置等 | **TEAMMEM** + **HTTP 同步**（强依赖 **OAuth / 官方 API** 路径） |

**含义**：Cursor 系往往把「**代码库索引**」和「**项目说明**」绑在同一产品叙事里；Claude Code 把 **auto-memory** 明确成 **对话沉淀的 Markdown 知识库**，与 **CLAUDE.md 说明文件**分轨，**代码真值仍以仓库为准**（提示里反复强调验证记忆）。

### C. GitHub Copilot Chat（编辑器内）

| 维度 | Copilot Chat（概括） | Claude Code / cc-haha |
|------|----------------------|----------------------|
| 跨会话持久记忆 | 通常**弱**；多依赖当前工作区与短期上下文 | **强**：`memory/` + Session Memory + 可选团队同步 |
| 可编辑性 | 用户较少直接编辑「记忆文件」 | **可直接编辑**、`/memory` 打开、可 grep |
| 后台整理 | 无公开等价 AutoDream | **AutoDream** 多会话 + 时间门控整理索引与主题 |

**含义**：Copilot 更偏**即时辅助**；Claude Code 更偏**长周期结对编程伴侣**的磁盘状态机。

### D. 纯「向量 RAG + 代码库」工具

| 维度 | 向量 RAG 方案 | Claude Code / cc-haha 记忆子系统 |
|------|----------------|----------------------------------|
| 检索机制 | embedding + 相似度 | **文件名 + frontmatter description** 进 manifest，**Sonnet 侧路**选最多 5 个路径 |
| 优点 | 模糊匹配、大规模代码库 | **可解释**（哪几个文件被挂上）、**无嵌入流水线**、**人类可读 diff** |
| 缺点 | 运维与一致性成本 | **不靠语义向量**，描述写不好则**选题质量**差；**默认不预取**时只靠索引行 |

**含义**：若你的需求是「整库模糊搜」，应在工具链里另配 **ripgrep / 索引服务**；auto-memory 解决的是**跨会话的陈述性知识**，不是替代代码搜索。

---

## 当前实现的主要优点

1. **双轨清晰**：**人写规范（CLAUDE.md）** 与 **模型写笔记（memory/）** 分离，便于 code review 与晋升规则。  
2. **可审计、可备份**：全是 **Markdown**，可用 Git（对 team 目录视策略）或备份 `~/.claude`。  
3. **与 Git 工作树一致**：**canonical root** 共享记忆目录，避免同一仓库多 worktree 笔记分裂。  
4. **上下文有界**：**`MEMORY.md` 行/字节上限**、主题附件 **4KB/文件**、会话累计 **60KB** 等，减少「记忆爆炸」拖垮单轮。  
5. **后台不阻塞主会话**：extract / AutoDream / Session Memory 多为 **fork + fire-and-forget**（Session Memory 为 hook），主线程继续响应。  
6. **安全与权限分层**：extract / dream **写仅限 memory 根**；**projectSettings 不可设 autoMemoryDirectory**；team 路径有 **symlink / traversal** 校验；上传前 **密钥扫描**。  
7. **可选团队同步**：在官方链路可用时，**Pull/Push + delta + 冲突重试**语义在源码里有完整注释。

---

## 当前实现的主要缺点与风险

1. **门控与标志多**：`tengu_moth_copse`、`tengu_coral_fern`、各类 feature 与 **GrowthBook** 组合，**默认行为**与「博客里的 Claude Code」可能不一致，**排障要对照源码**（见 [03](./03-implementation.md)）。  
2. **不是语义向量 RAG**：依赖 **description 质量**与侧路模型选题；**无**「整库 embedding 一键召回」。  
3. **预取默认常关闭**：**`tengu_moth_copse` 为 false** 时**不跑** `startRelevantMemoryPrefetch`，容易误以为「每轮都会智能挂载主题」。  
4. **陈旧性**：文件会旧；靠 **freshness 文案**与提示里「先验证再信」缓解，**不能从机制上消灭漂移**。  
5. **团队同步耦合生态**：**OAuth、官方 API、repo slug**；**cc-haha / 第三方 API** 场景下可能**不可用**或需替代方案。  
6. **Session Memory 依赖链长**：要 **autoCompact**、非 remote、门控开等，**不如「有个 summary 文件」听起来简单**。  
7. **KAIROS 与 AutoDream / TEAMMEM 互斥或分支复杂**：长会话日更、团队、传统索引 **三选一组合**有限，理解成本高。  
8. **`/remember` 等 Skill 可能未注册**：**`USER_TYPE=ant`** 等条件使开源/外发构建**功能少于**内部 dogfood 构建。

---

## 选型建议（极简）

- 要 **强规范、可评审** → 以 **CLAUDE.md / rules** 为主，auto-memory 只收「对话里才有的上下文」。  
- 要 **可移植、离线、可审计** → 本方案相对友好；接受 **Markdown 维护成本**。  
- 要 **整库模糊检索** → 另配工具或索引服务，**不要**指望 auto-memory 当向量库。  
- 要 **团队共享** → 评估是否能走 **官方 OAuth + team sync**；否则用 **仓库内文档 + CLAUDE.md** 更稳。

---

### 本系列导航

[index 概览](./index.md) · [00 学习路径](./00-reading-guide.md) · [01 使用指南](./01-usage-guide.md) · [02 场景与流程](./02-scenarios-and-flows.md) · [03 实现原理](./03-implementation.md) · [04 AutoDream](./04-autodream.md) · **05 竞品对比（本文）** · [06 外部资料](./06-external-reading.md)
