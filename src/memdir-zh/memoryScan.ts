/**
 * @file 记忆目录扫描与清单格式化
 *
 * ## 职责
 * 给定一个记忆根目录，**递归**列出其中所有 `.md` 文件（排除任意子路径下名为 `MEMORY.md` 的索引文件），
 * 对每个文件只读**前若干行**解析 YAML frontmatter，得到 `MemoryHeader` 列表，
 * 按 `mtime` 从新到旧排序并截断到 `MAX_MEMORY_FILES`（200）。
 *
 * ## 怎么用
 * - `scanMemoryFiles(memoryDir, signal)`：`memoryDir` 与 `getAutoMemPath()` 等一致；
 *   `signal` 用于取消正在进行的 range read。目录不可读或异常时返回 `[]`，不抛错。
 * - `formatMemoryManifest(headers)`：把扫描结果转成多行文本，供 **findRelevantMemories**
 *   的 selector 提示词或 **extractMemories** 预注入列表使用。
 *
 * ## 设计说明
 * 从 `findRelevantMemories.ts` 拆出，使 `extractMemories` 只依赖本模块即可扫描，
 * 不必引入 `sideQuery` / API 链，避免与 `memdir.ts` 循环依赖（#25372）。
 *
 * ## 类型 MemoryHeader
 * - `filename`：相对 `memoryDir` 的路径（可含子目录）。
 * - `filePath`：绝对路径。
 * - `description` / `type`：来自 frontmatter；缺失时 `description` 为 null、`type` 为 undefined。
 */

import { readdir } from 'fs/promises'
import { basename, join } from 'path'
import { parseFrontmatter } from '../utils/frontmatterParser.js'
import { readFileInRange } from '../utils/readFileInRange.js'
import { type MemoryType, parseMemoryType } from './memoryTypes.js'

export type MemoryHeader = {
  filename: string
  filePath: string
  mtimeMs: number
  description: string | null
  type: MemoryType | undefined
}

const MAX_MEMORY_FILES = 200
const FRONTMATTER_MAX_LINES = 30

/**
 * 扫描记忆目录中的 .md 文件，读取 frontmatter，返回按修改时间从新到旧排序的
 * 头信息列表（上限 `MAX_MEMORY_FILES`）。
 *
 * @param memoryDir - 记忆根目录绝对路径。
 * @param signal - 取消信号；传播给 `readFileInRange`。
 * @returns `MemoryHeader[]`；目录不可读或异常时返回 `[]`。
 *
 * 供 `findRelevantMemories`（查询时召回）与 `extractMemories`（预注入列表）共用。
 *
 * 单遍：`readFileInRange` 内部 stat 并返回 mtimeMs，读后再排序；N ≤ 200 时 syscall 更省。
 */
export async function scanMemoryFiles(
  memoryDir: string,
  signal: AbortSignal,
): Promise<MemoryHeader[]> {
  try {
    const entries = await readdir(memoryDir, { recursive: true })
    const mdFiles = entries.filter(
      f => f.endsWith('.md') && basename(f) !== 'MEMORY.md',
    )

    const headerResults = await Promise.allSettled(
      mdFiles.map(async (relativePath): Promise<MemoryHeader> => {
        const filePath = join(memoryDir, relativePath)
        const { content, mtimeMs } = await readFileInRange(
          filePath,
          0,
          FRONTMATTER_MAX_LINES,
          undefined,
          signal,
        )
        const { frontmatter } = parseFrontmatter(content, filePath)
        return {
          filename: relativePath,
          filePath,
          mtimeMs,
          description: frontmatter.description || null,
          type: parseMemoryType(frontmatter.type),
        }
      }),
    )

    return headerResults
      .filter(
        (r): r is PromiseFulfilledResult<MemoryHeader> =>
          r.status === 'fulfilled',
      )
      .map(r => r.value)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_MEMORY_FILES)
  } catch {
    return []
  }
}

/**
 * 将记忆头信息格式化为文本清单：每行 `- [type] 相对路径 (ISO时间): 描述`。
 *
 * @param memories - 通常为 `scanMemoryFiles` 的返回值。
 * @returns 单字符串，可直接嵌入 selector 的 user 消息。
 */
export function formatMemoryManifest(memories: MemoryHeader[]): string {
  return memories
    .map(m => {
      const tag = m.type ? `[${m.type}] ` : ''
      const ts = new Date(m.mtimeMs).toISOString()
      return m.description
        ? `- ${tag}${m.filename} (${ts}): ${m.description}`
        : `- ${tag}${m.filename} (${ts})`
    })
    .join('\n')
}
