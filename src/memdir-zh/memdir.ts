/**
 * @file 记忆系统提示构建与入口加载（memdir 核心）
 *
 * ## 职责概览
 * 把「文件型记忆」的产品规则整理成发给模型的 **Markdown 长提示**，并在会话加载时
 * 决定注入哪一套文案（仅 auto / auto+team / KAIROS 按日日志 / 关闭）。同时提供
 * `MEMORY.md` **截断**、目录 **ensure**、以及「如何搜历史上下文」段落生成。
 *
 * ## 主入口：loadMemoryPrompt()
 * - **异步**；在组装 system prompt 时调用（通常经 `systemPromptSection` 缓存）。
 * - 返回 `string | null`：`null` 表示自动记忆关闭，不注入记忆段。
 * - 分支摘要：
 *   1. `feature('KAIROS') && isAutoMemoryEnabled() && getKairosActive()` → 按日日志模式文案。
 *   2. `feature('TEAMMEM') && isTeamMemoryEnabled()` → `teamMemPrompts.buildCombinedMemoryPrompt`。
 *   3. `isAutoMemoryEnabled()` → `buildMemoryLines(...).join('\n')`（单目录 auto memory）。
 *   4. 否则打遥测并返回 `null`。
 * - 副作用：`ensureMemoryDirExists`、异步 `logMemoryDirCounts`、可能 `logEvent`。
 *
 * ## 其他常用导出
 * - `buildMemoryPrompt({ displayName, memoryDir, extraGuidelines? })`：**智能体记忆**用，
 *   同步读 `memoryDir + MEMORY.md`，与 `buildMemoryLines` 拼接成完整字符串。
 * - `buildMemoryLines(...)`：只要规则段落、不要已读入的索引正文时复用（system prompt 可把
 *   MEMORY.md 从别处注入）。
 * - `truncateEntrypointContent(raw)`：`MEMORY.md` 超长时按行数 + 字节双上限截断并附警告。
 * - `buildSearchingPastContextSection(autoMemDir)`：若 GB 开关开启，返回「搜记忆目录 + 搜 transcript」
 *   的说明行数组。
 * - 常量：`ENTRYPOINT_NAME`、`MAX_ENTRYPOINT_LINES`、`MAX_ENTRYPOINT_BYTES`、`DIR_EXISTS_GUIDANCE` 等。
 *
 * ## TEAMMEM 与动态 require
 * `feature('TEAMMEM')` 为假时，`teamMemPaths` / `teamMemPrompts` 为 null，相关代码不打包。
 *
 * ## 相关模块
 * - 路径：`paths.ts`、`teamMemPaths.ts`；类型与静态段落：`memoryTypes.ts`；
 *   相关性预选：`findRelevantMemories.ts` + `memoryScan.ts`；新鲜度：`memoryAge.ts`。
 */
import { feature } from 'bun:bundle'
import { join } from 'path'
import { getFsImplementation } from '../utils/fsOperations.js'
import { getAutoMemPath, isAutoMemoryEnabled } from './paths.js'

// 按 TEAMMEM 特性条件加载 teamMemPaths，避免无关打包。
/* eslint-disable @typescript-eslint/no-require-imports */
const teamMemPaths = feature('TEAMMEM')
  ? (require('./teamMemPaths.js') as typeof import('./teamMemPaths.js'))
  : null

import { getKairosActive, getOriginalCwd } from '../bootstrap/state.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
/* eslint-enable @typescript-eslint/no-require-imports */
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../services/analytics/index.js'
import { GREP_TOOL_NAME } from '../tools/GrepTool/prompt.js'
import { isReplModeEnabled } from '../tools/REPLTool/constants.js'
import { logForDebugging } from '../utils/debug.js'
import { hasEmbeddedSearchTools } from '../utils/embeddedTools.js'
import { isEnvTruthy } from '../utils/envUtils.js'
import { formatFileSize } from '../utils/format.js'
import { getProjectDir } from '../utils/sessionStorage.js'
import { getInitialSettings } from '../utils/settings/settings.js'
import {
  MEMORY_FRONTMATTER_EXAMPLE,
  TRUSTING_RECALL_SECTION,
  TYPES_SECTION_INDIVIDUAL,
  WHAT_NOT_TO_SAVE_SECTION,
  WHEN_TO_ACCESS_SECTION,
} from './memoryTypes.js'

/** 记忆索引文件名（位于各记忆根目录下）。 */
export const ENTRYPOINT_NAME = 'MEMORY.md'
/** 载入上下文时 `MEMORY.md` 最多保留的行数；超出则截断并提示。 */
export const MAX_ENTRYPOINT_LINES = 200
// 200 行时约每行 125 字符；覆盖当前 p97；捕获越过行数上限仍偏长的索引
//（p100 观测：不足 200 行仍可达 197KB）。
/** 与行数上限配合：限制索引总字节，防止单行极长撑爆上下文。 */
export const MAX_ENTRYPOINT_BYTES = 25_000
const AUTO_MEM_DISPLAY_NAME = 'auto memory'

export type EntrypointTruncation = {
  content: string
  lineCount: number
  byteCount: number
  wasLineTruncated: boolean
  wasByteTruncated: boolean
}

/**
 * 将 `MEMORY.md` 全文截断到行数与字节双上限，并在文末追加英文警告说明触发了哪项上限。
 *
 * 顺序：先按 `MAX_ENTRYPOINT_LINES` 截行，再按 `MAX_ENTRYPOINT_BYTES` 在上一合法换行处截断，
 * 避免半行切断。`wasByteTruncated` 依据**截断前**总字节判断，避免超长单行被低估。
 *
 * @param raw - 磁盘读入的完整索引文本。
 * @returns 截断后正文 + 元数据（行数/字节数为原始统计，供遥测）。
 *
 * `buildMemoryPrompt` 与 claudemd `getMemoryFiles` 等共用。
 */
export function truncateEntrypointContent(raw: string): EntrypointTruncation {
  const trimmed = raw.trim()
  const contentLines = trimmed.split('\n')
  const lineCount = contentLines.length
  const byteCount = trimmed.length

  const wasLineTruncated = lineCount > MAX_ENTRYPOINT_LINES
  // 检查原始字节数 — 超长行是字节上限针对的失败模式，
  // 行截断后的尺寸会低估警告严重程度。
  const wasByteTruncated = byteCount > MAX_ENTRYPOINT_BYTES

  if (!wasLineTruncated && !wasByteTruncated) {
    return {
      content: trimmed,
      lineCount,
      byteCount,
      wasLineTruncated,
      wasByteTruncated,
    }
  }

  let truncated = wasLineTruncated
    ? contentLines.slice(0, MAX_ENTRYPOINT_LINES).join('\n')
    : trimmed

  if (truncated.length > MAX_ENTRYPOINT_BYTES) {
    const cutAt = truncated.lastIndexOf('\n', MAX_ENTRYPOINT_BYTES)
    truncated = truncated.slice(0, cutAt > 0 ? cutAt : MAX_ENTRYPOINT_BYTES)
  }

  const reason =
    wasByteTruncated && !wasLineTruncated
      ? `${formatFileSize(byteCount)} (limit: ${formatFileSize(MAX_ENTRYPOINT_BYTES)}) — index entries are too long`
      : wasLineTruncated && !wasByteTruncated
        ? `${lineCount} lines (limit: ${MAX_ENTRYPOINT_LINES})`
        : `${lineCount} lines and ${formatFileSize(byteCount)}`

  return {
    content:
      truncated +
      `\n\n> WARNING: ${ENTRYPOINT_NAME} is ${reason}. Only part of it was loaded. Keep index entries to one line under ~200 chars; move detail into topic files.`,
    lineCount,
    byteCount,
    wasLineTruncated,
    wasByteTruncated,
  }
}

// 按 TEAMMEM 特性条件加载 teamMemPrompts。
/* eslint-disable @typescript-eslint/no-require-imports */
const teamMemPrompts = feature('TEAMMEM')
  ? (require('./teamMemPrompts.js') as typeof import('./teamMemPrompts.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

/**
 * 附加在每条记忆目录提示后的共用说明文案。
 * 曾因 Claude 写入前反复 `ls`/`mkdir -p` 浪费轮次而加入。
 * 运行时通过 ensureMemoryDirExists() 保证目录已存在。
 */
export const DIR_EXISTS_GUIDANCE =
  'This directory already exists — write to it directly with the Write tool (do not run mkdir or check for its existence).'
export const DIRS_EXIST_GUIDANCE =
  'Both directories already exist — write to them directly with the Write tool (do not run mkdir or check for their existence).'

/**
 * 确保记忆目录存在（递归创建）。幂等。
 *
 * 典型由 `loadMemoryPrompt` 在注入提示前调用（常配合 systemPromptSection 每会话缓存），
 * 使提示里可写「目录已存在、勿再 mkdir」而模型仍不会写失败。
 * `FsOperations.mkdir` 已处理 EEXIST；其它错误仅 debug 日志，不阻塞提示构建。
 *
 * @param memoryDir - 一般为 `getAutoMemPath()` 或 `getTeamMemPath()`（带尾部分隔符亦可）。
 */
export async function ensureMemoryDirExists(memoryDir: string): Promise<void> {
  const fs = getFsImplementation()
  try {
    await fs.mkdir(memoryDir)
  } catch (e) {
    // fs.mkdir 内部已处理 EEXIST。能进到这里的是真问题（EACCES/EPERM/EROFS）—
    // 记录日志以便 --debug 可见原因。提示构建仍继续；模型的 Write 会暴露真实权限错误
    //（且 FileWriteTool 会自行 mkdir 父目录）。
    const code =
      e instanceof Error && 'code' in e && typeof e.code === 'string'
        ? e.code
        : undefined
    logForDebugging(
      `ensureMemoryDirExists failed for ${memoryDir}: ${code ?? String(e)}`,
      { level: 'debug' },
    )
  }
}

/**
 * 异步记录记忆目录内文件/子目录数量。
 * 即发即忘 — 不阻塞提示构建。
 */
function logMemoryDirCounts(
  memoryDir: string,
  baseMetadata: Record<
    string,
    | number
    | boolean
    | AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
  >,
): void {
  const fs = getFsImplementation()
  void fs.readdir(memoryDir).then(
    dirents => {
      let fileCount = 0
      let subdirCount = 0
      for (const d of dirents) {
        if (d.isFile()) {
          fileCount++
        } else if (d.isDirectory()) {
          subdirCount++
        }
      }
      logEvent('tengu_memdir_loaded', {
        ...baseMetadata,
        total_file_count: fileCount,
        total_subdir_count: subdirCount,
      })
    },
    () => {
      // 目录不可读 — 记录事件但不带计数
      logEvent('tengu_memdir_loaded', baseMetadata)
    },
  )
}

/**
 * 构建带类型约束的记忆行为说明（**不含**已读取的 `MEMORY.md` 正文）。
 *
 * @param displayName - 展示用标题，如 `auto memory` 或智能体名。
 * @param memoryDir - 记忆根目录绝对路径（建议带尾部分隔符，与提示中 `\`path\`` 展示一致）。
 * @param extraGuidelines - 可选追加条款（如 Cowork 注入的策略段落）。
 * @param skipIndex - true 时不描述「第二步写入 MEMORY.md 索引」。
 * @returns 多行字符串数组；调用方常再 `join('\n')` 或与 `## MEMORY.md` 段落拼接。
 *
 * 将记忆限制为封闭四类；可从当前项目状态推导的内容明确排除。
 * **仅个人变体**：无 `## Memory scope`，类型块无 `<scope>`。
 * `buildMemoryPrompt` 与仅注入规则段的 system prompt 路径共用本函数。
 */
export function buildMemoryLines(
  displayName: string,
  memoryDir: string,
  extraGuidelines?: string[],
  skipIndex = false,
): string[] {
  const howToSave = skipIndex
    ? [
        '## How to save memories',
        '',
        'Write each memory to its own file (e.g., `user_role.md`, `feedback_testing.md`) using this frontmatter format:',
        '',
        ...MEMORY_FRONTMATTER_EXAMPLE,
        '',
        '- Keep the name, description, and type fields in memory files up-to-date with the content',
        '- Organize memory semantically by topic, not chronologically',
        '- Update or remove memories that turn out to be wrong or outdated',
        '- Do not write duplicate memories. First check if there is an existing memory you can update before writing a new one.',
      ]
    : [
        '## How to save memories',
        '',
        'Saving a memory is a two-step process:',
        '',
        '**Step 1** — write the memory to its own file (e.g., `user_role.md`, `feedback_testing.md`) using this frontmatter format:',
        '',
        ...MEMORY_FRONTMATTER_EXAMPLE,
        '',
        `**Step 2** — add a pointer to that file in \`${ENTRYPOINT_NAME}\`. \`${ENTRYPOINT_NAME}\` is an index, not a memory — each entry should be one line, under ~150 characters: \`- [Title](file.md) — one-line hook\`. It has no frontmatter. Never write memory content directly into \`${ENTRYPOINT_NAME}\`.`,
        '',
        `- \`${ENTRYPOINT_NAME}\` is always loaded into your conversation context — lines after ${MAX_ENTRYPOINT_LINES} will be truncated, so keep the index concise`,
        '- Keep the name, description, and type fields in memory files up-to-date with the content',
        '- Organize memory semantically by topic, not chronologically',
        '- Update or remove memories that turn out to be wrong or outdated',
        '- Do not write duplicate memories. First check if there is an existing memory you can update before writing a new one.',
      ]

  const lines: string[] = [
    `# ${displayName}`,
    '',
    `You have a persistent, file-based memory system at \`${memoryDir}\`. ${DIR_EXISTS_GUIDANCE}`,
    '',
    "You should build up this memory system over time so that future conversations can have a complete picture of who the user is, how they'd like to collaborate with you, what behaviors to avoid or repeat, and the context behind the work the user gives you.",
    '',
    'If the user explicitly asks you to remember something, save it immediately as whichever type fits best. If they ask you to forget something, find and remove the relevant entry.',
    '',
    ...TYPES_SECTION_INDIVIDUAL,
    ...WHAT_NOT_TO_SAVE_SECTION,
    '',
    ...howToSave,
    '',
    ...WHEN_TO_ACCESS_SECTION,
    '',
    ...TRUSTING_RECALL_SECTION,
    '',
    '## Memory and other forms of persistence',
    'Memory is one of several persistence mechanisms available to you as you assist the user in a given conversation. The distinction is often that memory can be recalled in future conversations and should not be used for persisting information that is only useful within the scope of the current conversation.',
    '- When to use or update a plan instead of memory: If you are about to start a non-trivial implementation task and would like to reach alignment with the user on your approach you should use a Plan rather than saving this information to memory. Similarly, if you already have a plan within the conversation and you have changed your approach persist that change by updating the plan rather than saving a memory.',
    '- When to use or update tasks instead of memory: When you need to break your work in current conversation into discrete steps or keep track of your progress use tasks instead of saving to memory. Tasks are great for persisting information about the work that needs to be done in the current conversation, but memory should be reserved for information that will be useful in future conversations.',
    '',
    ...(extraGuidelines ?? []),
    '',
  ]

  lines.push(...buildSearchingPastContextSection(memoryDir))

  return lines
}

/**
 * 构建含 `MEMORY.md` 正文（经截断）的完整记忆提示字符串。
 *
 * @param params.displayName - 如 `auto memory` 或 agent 显示名。
 * @param params.memoryDir - 根目录；入口路径为 `memoryDir + ENTRYPOINT_NAME`（调用方须保证拼接规则一致）。
 * @param params.extraGuidelines - 可选。
 *
 * **同步**读盘；目录不存在应在调用前 `ensureMemoryDirExists`。供智能体记忆等无 claudemd 注入链路的场景。
 */
export function buildMemoryPrompt(params: {
  displayName: string
  memoryDir: string
  extraGuidelines?: string[]
}): string {
  const { displayName, memoryDir, extraGuidelines } = params
  const fs = getFsImplementation()
  const entrypoint = memoryDir + ENTRYPOINT_NAME

  // 创建目录由调用方负责（loadMemoryPrompt / loadAgentMemoryPrompt）。
  // 构建器只读，不 mkdir。

  // 读取已有记忆入口（同步：提示构建为同步）
  let entrypointContent = ''
  try {
    // 提示构建为同步流程，此处使用同步读文件。
    // eslint-disable-next-line custom-rules/no-sync-fs
    entrypointContent = fs.readFileSync(entrypoint, { encoding: 'utf-8' })
  } catch {
    // 尚无记忆文件
  }

  const lines = buildMemoryLines(displayName, memoryDir, extraGuidelines)

  if (entrypointContent.trim()) {
    const t = truncateEntrypointContent(entrypointContent)
    const memoryType = displayName === AUTO_MEM_DISPLAY_NAME ? 'auto' : 'agent'
    logMemoryDirCounts(memoryDir, {
      content_length: t.byteCount,
      line_count: t.lineCount,
      was_truncated: t.wasLineTruncated,
      was_byte_truncated: t.wasByteTruncated,
      memory_type:
        memoryType as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    lines.push(`## ${ENTRYPOINT_NAME}`, '', t.content)
  } else {
    lines.push(
      `## ${ENTRYPOINT_NAME}`,
      '',
      `Your ${ENTRYPOINT_NAME} is currently empty. When you save new memories, they will appear here.`,
    )
  }

  return lines.join('\n')
}

/**
 * 助手模式每日日志提示。由 feature('KAIROS') 控制。
 *
 * 助手会话近似常驻，故智能体以追加方式写入按日期命名的日志，而非把 MEMORY.md 当活索引维护。
 * 夜间单独的 /dream 技能将日志提炼为主题文件 + MEMORY.md。MEMORY.md 仍经 claudemd.ts
 * 加载为提炼索引 — 本提示仅改变新记忆写入位置。
 */
function buildAssistantDailyLogPrompt(skipIndex = false): string {
  const memoryDir = getAutoMemPath()
  // 用模式描述路径而非内联当天具体路径：
  // 本提示由 systemPromptSection('memory', ...) 缓存，日期变更不会失效。
  // 模型从 date_change 附件（午夜滚动时追加在末尾）推导当前日期，
  // 而非用户上下文消息 — 后者有意保持陈旧以在跨午夜时保留提示缓存前缀。
  const logPathPattern = join(memoryDir, 'logs', 'YYYY', 'MM', 'YYYY-MM-DD.md')

  const lines: string[] = [
    '# auto memory',
    '',
    `You have a persistent, file-based memory system found at: \`${memoryDir}\``,
    '',
    "This session is long-lived. As you work, record anything worth remembering by **appending** to today's daily log file:",
    '',
    `\`${logPathPattern}\``,
    '',
    "Substitute today's date (from `currentDate` in your context) for `YYYY-MM-DD`. When the date rolls over mid-session, start appending to the new day's file.",
    '',
    'Write each entry as a short timestamped bullet. Create the file (and parent directories) on first write if it does not exist. Do not rewrite or reorganize the log — it is append-only. A separate nightly process distills these logs into `MEMORY.md` and topic files.',
    '',
    '## What to log',
    '- User corrections and preferences ("use bun, not npm"; "stop summarizing diffs")',
    '- Facts about the user, their role, or their goals',
    '- Project context that is not derivable from the code (deadlines, incidents, decisions and their rationale)',
    '- Pointers to external systems (dashboards, Linear projects, Slack channels)',
    '- Anything the user explicitly asks you to remember',
    '',
    ...WHAT_NOT_TO_SAVE_SECTION,
    '',
    ...(skipIndex
      ? []
      : [
          `## ${ENTRYPOINT_NAME}`,
          `\`${ENTRYPOINT_NAME}\` is the distilled index (maintained nightly from your logs) and is loaded into your context automatically. Read it for orientation, but do not edit it directly — record new information in today's log instead.`,
          '',
        ]),
    ...buildSearchingPastContextSection(memoryDir),
  ]

  return lines.join('\n')
}

/**
 * 若 GrowthBook `tengu_coral_fern` 开启，返回「Searching past context」小节行数组；否则 `[]`。
 *
 * 内容指导模型：先在 `autoMemDir` 下 grep 记忆 `.md`，再在项目 transcript 目录 grep `.jsonl`。
 * 会根据是否嵌入式搜索工具 / REPL 模式选择 **shell grep** 文案或 **Grep 工具**文案。
 *
 * @param autoMemDir - 通常传 `getAutoMemPath()`。
 */
export function buildSearchingPastContextSection(autoMemDir: string): string[] {
  if (!getFeatureValue_CACHED_MAY_BE_STALE('tengu_coral_fern', false)) {
    return []
  }
  const projectDir = getProjectDir(getOriginalCwd())
  // Ant 原生构建将 grep 别名到嵌入式 ugrep 并移除独立 Grep 工具，故在那里给模型真实 shell 调用形式。
  // REPL 模式下 Grep 与 Bash 不直接暴露 — 模型在 REPL 脚本内调用它们，
  // 因而脚本里写的仍是 grep 的 shell 形式。
  const embedded = hasEmbeddedSearchTools() || isReplModeEnabled()
  const memSearch = embedded
    ? `grep -rn "<search term>" ${autoMemDir} --include="*.md"`
    : `${GREP_TOOL_NAME} with pattern="<search term>" path="${autoMemDir}" glob="*.md"`
  const transcriptSearch = embedded
    ? `grep -rn "<search term>" ${projectDir}/ --include="*.jsonl"`
    : `${GREP_TOOL_NAME} with pattern="<search term>" path="${projectDir}/" glob="*.jsonl"`
  return [
    '## Searching past context',
    '',
    'When looking for past context:',
    '1. Search topic files in your memory directory:',
    '```',
    memSearch,
    '```',
    '2. Session transcript logs (last resort — large files, slow):',
    '```',
    transcriptSearch,
    '```',
    'Use narrow search terms (error messages, file paths, function names) rather than broad keywords.',
    '',
  ]
}

/**
 * 加载统一记忆提示文本，供拼入系统提示（或等价缓存键）。
 *
 * 分支：
 * - **KAIROS**：长会话按日日志模式（与 TEAMMEM 互斥优先级见代码注释）。
 * - **TEAMMEM + isTeamMemoryEnabled()**：双目录合并文案（`buildCombinedMemoryPrompt`）。
 * - **仅 auto**：`buildMemoryLines('auto memory', getAutoMemPath(), ...)` 拼接字符串。
 * - **关闭**：返回 `null`，并可能打 `tengu_memdir_disabled` / `tengu_team_memdir_disabled`。
 *
 * @returns Markdown 字符串，或 `null`。
 */
export async function loadMemoryPrompt(): Promise<string | null> {
  const autoEnabled = isAutoMemoryEnabled()

  const skipIndex = getFeatureValue_CACHED_MAY_BE_STALE(
    'tengu_moth_copse',
    false,
  )

  // KAIROS 每日日志模式优先于 TEAMMEM：仅追加日志与团队同步（双方读写共享 MEMORY.md）不兼容。
  // 此处以 `autoEnabled` 为闸，使 !autoEnabled 落入下方 tengu_memdir_disabled 遥测块，
  // 与非 KAIROS 路径一致。
  if (feature('KAIROS') && autoEnabled && getKairosActive()) {
    logMemoryDirCounts(getAutoMemPath(), {
      memory_type:
        'auto' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return buildAssistantDailyLogPrompt(skipIndex)
  }

  // Cowork 经环境变量注入记忆策略文案；传入所有构建器。
  const coworkExtraGuidelines =
    process.env.CLAUDE_COWORK_MEMORY_EXTRA_GUIDELINES
  const extraGuidelines =
    coworkExtraGuidelines && coworkExtraGuidelines.trim().length > 0
      ? [coworkExtraGuidelines]
      : undefined

  if (feature('TEAMMEM')) {
    if (teamMemPaths!.isTeamMemoryEnabled()) {
      const autoDir = getAutoMemPath()
      const teamDir = teamMemPaths!.getTeamMemPath()
      // 运行时保证这些目录存在，模型无需先检查。提示文案对应「已存在」。
      // 只建 teamDir 即可：getTeamMemPath() 定义为 join(getAutoMemPath(), 'team')，
      // 递归 mkdir team 会顺带创建 auto 父目录。若日后 team 不再挂在 auto 下，
      // 需在此对 autoDir 再调一次 ensureMemoryDirExists。
      await ensureMemoryDirExists(teamDir)
      logMemoryDirCounts(autoDir, {
        memory_type:
          'auto' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      logMemoryDirCounts(teamDir, {
        memory_type:
          'team' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      })
      return teamMemPrompts!.buildCombinedMemoryPrompt(
        extraGuidelines,
        skipIndex,
      )
    }
  }

  if (autoEnabled) {
    const autoDir = getAutoMemPath()
    // 运行时保证目录存在，模型无需先检查。提示文案对应「已存在」。
    await ensureMemoryDirExists(autoDir)
    logMemoryDirCounts(autoDir, {
      memory_type:
        'auto' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    })
    return buildMemoryLines(
      'auto memory',
      autoDir,
      extraGuidelines,
      skipIndex,
    ).join('\n')
  }

  logEvent('tengu_memdir_disabled', {
    disabled_by_env_var: isEnvTruthy(
      process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY,
    ),
    disabled_by_setting:
      !isEnvTruthy(process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY) &&
      getInitialSettings().autoMemoryEnabled === false,
  })
  // 直接以 GB 标志为闸，不用 isTeamMemoryEnabled() — 该函数先查 isAutoMemoryEnabled()，
  // 在本分支必为 false。此处要的是「该用户是否曾属于团队记忆实验组」。
  if (getFeatureValue_CACHED_MAY_BE_STALE('tengu_herring_clock', false)) {
    logEvent('tengu_team_memdir_disabled', {})
  }
  return null
}
