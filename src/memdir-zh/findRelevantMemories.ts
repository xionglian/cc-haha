/**
 * @file 记忆相关性召回（RAG 式预选）
 *
 * ## 职责
 * 在用户发消息后、主模型全量读记忆之前，根据**当前用户 query** 从记忆目录里
 * 挑出最多 5 个「最可能有用」的 .md 主题文件。实现上先 `scanMemoryFiles` 拿
 * 文件名 + frontmatter 摘要，再发一次 **sideQuery**（默认 Sonnet）用结构化 JSON
 * 返回 `selected_memories` 文件名列表。
 *
 * ## 怎么用（对开发者）
 * - 调用 `findRelevantMemories(query, memoryDir, signal, recentTools?, alreadySurfaced?)`：
 *   - `memoryDir` 一般为 `getAutoMemPath()`（或智能体专用记忆目录，与系统提示一致）。
 *   - `signal` 与会话/请求取消联动，避免用户中断后仍打 API。
 *   - `recentTools`：当前轮附近用过的工具名；用于抑制「工具用法说明类」记忆误选。
 *   - `alreadySurfaced`：此前轮次已注入上下文的绝对路径集合，避免重复占满 5 槽。
 * - 返回的 `RelevantMemory[]` 含 `path`（绝对路径）与 `mtimeMs`，供上层拼 system
 *   reminder 或 freshness 文案（见 `memoryAge.ts`）。
 *
 * ## 依赖与拆分
 * - 扫描逻辑在 `memoryScan.ts`，避免本文件拉 `sideQuery` 时与 `memdir.ts` 形成循环依赖。
 * - 若开启 `MEMORY_SHAPE_TELEMETRY`，会动态 `require('./memoryShapeTelemetry.js')` 打遥测。
 *
 * ## 注意
 * - `MEMORY.md` 入口索引在扫描阶段已排除，不在候选列表中。
 * - 选择失败或 abort 时返回空数组，不抛错（主流程应可降级为「不注入相关记忆」）。
 */
import { feature } from 'bun:bundle'
import { logForDebugging } from '../utils/debug.js'
import { errorMessage } from '../utils/errors.js'
import { getDefaultSonnetModel } from '../utils/model/model.js'
import { sideQuery } from '../utils/sideQuery.js'
import { jsonParse } from '../utils/slowOperations.js'
import {
  formatMemoryManifest,
  type MemoryHeader,
  scanMemoryFiles,
} from './memoryScan.js'

export type RelevantMemory = {
  path: string
  mtimeMs: number
}

const SELECT_MEMORIES_SYSTEM_PROMPT = `You are selecting memories that will be useful to Claude Code as it processes a user's query. You will be given the user's query and a list of available memory files with their filenames and descriptions.

Return a list of filenames for the memories that will clearly be useful to Claude Code as it processes the user's query (up to 5). Only include memories that you are certain will be helpful based on their name and description.
- If you are unsure if a memory will be useful in processing the user's query, then do not include it in your list. Be selective and discerning.
- If there are no memories in the list that would clearly be useful, feel free to return an empty list.
- If a list of recently-used tools is provided, do not select memories that are usage reference or API documentation for those tools (Claude Code is already exercising them). DO still select memories containing warnings, gotchas, or known issues about those tools — active use is exactly when those matter.
`

/**
 * 通过扫描记忆文件头并请 Sonnet 挑选，找出与查询相关的记忆文件。
 *
 * @param query - 当前用户消息或用于相关性判断的文本（与主会话 query 一致即可）。
 * @param memoryDir - 记忆根目录（通常以路径分隔符结尾，与 `getAutoMemPath()` 一致）。
 * @param signal - 取消信号；abort 时内部 sideQuery 与解析短路，返回 []。
 * @param recentTools - 可选；近期工具名列表，写入 selector 用户消息，减少工具文档类误选。
 * @param alreadySurfaced - 可选；已注入过的 `filePath` 集合，从候选中预先剔除。
 * @returns 最多 5 条 `{ path, mtimeMs }`；无候选或全被过滤时返回 []。
 *
 * 排除 MEMORY.md（扫描层已过滤；索引通常已在系统提示中）。
 * 透传 mtime 以便调用方在不二次 stat 的情况下向主模型展示新鲜度。
 */
export async function findRelevantMemories(
  query: string,
  memoryDir: string,
  signal: AbortSignal,
  recentTools: readonly string[] = [],
  alreadySurfaced: ReadonlySet<string> = new Set(),
): Promise<RelevantMemory[]> {
  const memories = (await scanMemoryFiles(memoryDir, signal)).filter(
    m => !alreadySurfaced.has(m.filePath),
  )
  if (memories.length === 0) {
    return []
  }

  const selectedFilenames = await selectRelevantMemories(
    query,
    memories,
    signal,
    recentTools,
  )
  const byFilename = new Map(memories.map(m => [m.filename, m]))
  const selected = selectedFilenames
    .map(filename => byFilename.get(filename))
    .filter((m): m is MemoryHeader => m !== undefined)

  // 即使未选中也会触发：选择率需要分母；
  // 且 -1 的 age 可区分「已运行但未选」与「从未运行」。
  if (feature('MEMORY_SHAPE_TELEMETRY')) {
    // 按特性条件加载遥测模块。
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { logMemoryRecallShape } =
      require('./memoryShapeTelemetry.js') as typeof import('./memoryShapeTelemetry.js')
    /* eslint-enable @typescript-eslint/no-require-imports */
    logMemoryRecallShape(memories, selected)
  }

  return selected.map(m => ({ path: m.filePath, mtimeMs: m.mtimeMs }))
}

/**
 * 调用 sideQuery，让模型从 manifest 中选出文件名列表。
 * 响应经 JSON schema 约束为 `{ selected_memories: string[] }`，再与磁盘上存在的文件名求交集。
 * 异常或无效块时返回 []（由上层决定是否打日志）。
 */
async function selectRelevantMemories(
  query: string,
  memories: MemoryHeader[],
  signal: AbortSignal,
  recentTools: readonly string[],
): Promise<string[]> {
  const validFilenames = new Set(memories.map(m => m.filename))

  const manifest = formatMemoryManifest(memories)

  // 当 Claude Code 正在使用某工具（如 mcp__X__spawn）时，
  // 再展示该工具的参考文档是噪音 — 对话里已有可用用法。
  // 否则选择器易因关键词重叠误选（查询与描述里都有 "spawn" → 假阳性）。
  const toolsSection =
    recentTools.length > 0
      ? `\n\nRecently used tools: ${recentTools.join(', ')}`
      : ''

  try {
    const result = await sideQuery({
      model: getDefaultSonnetModel(),
      system: SELECT_MEMORIES_SYSTEM_PROMPT,
      skipSystemPromptPrefix: true,
      messages: [
        {
          role: 'user',
          content: `Query: ${query}\n\nAvailable memories:\n${manifest}${toolsSection}`,
        },
      ],
      max_tokens: 256,
      output_format: {
        type: 'json_schema',
        schema: {
          type: 'object',
          properties: {
            selected_memories: { type: 'array', items: { type: 'string' } },
          },
          required: ['selected_memories'],
          additionalProperties: false,
        },
      },
      signal,
      querySource: 'memdir_relevance',
    })

    const textBlock = result.content.find(block => block.type === 'text')
    if (!textBlock || textBlock.type !== 'text') {
      return []
    }

    const parsed: { selected_memories: string[] } = jsonParse(textBlock.text)
    return parsed.selected_memories.filter(f => validFilenames.has(f))
  } catch (e) {
    if (signal.aborted) {
      return []
    }
    logForDebugging(
      `[memdir] selectRelevantMemories failed: ${errorMessage(e)}`,
      { level: 'warn' },
    )
    return []
  }
}
