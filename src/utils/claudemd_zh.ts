/**
 * 记忆文件按以下顺序加载：
 *
 * 1. 托管记忆（如 /etc/claude-code/CLAUDE.md）— 面向所有用户的全局说明
 * 2. 用户记忆（~/.claude/CLAUDE.md）— 面向所有项目的私有全局说明
 * 3. 项目记忆（各项目根目录的 CLAUDE.md、.claude/CLAUDE.md、.claude/rules/*.md）— 随代码库检入的说明
 * 4. 本地记忆（项目根目录的 CLAUDE.local.md）— 仅本项目的私有说明
 *
 * 加载顺序与优先级相反：越晚加载的文件优先级越高，模型会更多关注靠后的内容。
 *
 * 文件发现规则：
 * - 用户记忆从用户主目录加载
 * - 项目与本地记忆从当前目录向上遍历至根目录发现
 * - 离当前工作目录越近的文件优先级越高（越晚加载）
 * - 每一层目录都会检查 CLAUDE.md、.claude/CLAUDE.md 及 .claude/rules/ 下全部 .md，作为项目记忆
 *
 * 记忆 @include 指令：
 * - 记忆文件可用 @ 语法包含其他文件
 * - 语法：@path、@./相对路径、@~/主目录路径、@/绝对路径
 * - 无前缀的 @path 视为相对路径（与 @./path 相同）
 * - 仅在叶子文本节点生效（代码块、行内代码字符串内不解析）
 * - 被包含文件作为独立条目追加（与实现中的顺序一致，见 processMemoryFile）
 * - 通过已处理路径集合防止循环引用
 * - 不存在的文件静默忽略
 */

import { feature } from 'bun:bundle'
import ignore from 'ignore'
import memoize from 'lodash-es/memoize.js'
import { Lexer } from 'marked'
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  parse,
  relative,
  sep,
} from 'path'
import picomatch from 'picomatch'
import { logEvent } from 'src/services/analytics/index.js'
import {
  getAdditionalDirectoriesForClaudeMd,
  getOriginalCwd,
} from '../bootstrap/state.js'
import { truncateEntrypointContent } from '../memdir/memdir.js'
import { getAutoMemEntrypoint, isAutoMemoryEnabled } from '../memdir/paths.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
import {
  getCurrentProjectConfig,
  getManagedClaudeRulesDir,
  getMemoryPath,
  getUserClaudeRulesDir,
} from './config.js'
import { logForDebugging } from './debug.js'
import { logForDiagnosticsNoPII } from './diagLogs.js'
import { getClaudeConfigHomeDir, isEnvTruthy } from './envUtils.js'
import { getErrnoCode } from './errors.js'
import { normalizePathForComparison } from './file.js'
import { cacheKeys, type FileStateCache } from './fileStateCache.js'
import {
  parseFrontmatter,
  splitPathInFrontmatter,
} from './frontmatterParser.js'
import { getFsImplementation, safeResolvePath } from './fsOperations.js'
import { findCanonicalGitRoot, findGitRoot } from './git.js'
import {
  executeInstructionsLoadedHooks,
  hasInstructionsLoadedHook,
  type InstructionsLoadReason,
  type InstructionsMemoryType,
} from './hooks.js'
import type { MemoryType } from './memory/types.js'
import { expandPath } from './path.js'
import { pathInWorkingPath } from './permissions/filesystem.js'
import { isSettingSourceEnabled } from './settings/constants.js'
import { getInitialSettings } from './settings/settings.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const teamMemPaths = feature('TEAMMEM')
  ? (require('../memdir/teamMemPaths.js') as typeof import('../memdir/teamMemPaths.js'))
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

let hasLoggedInitialLoad = false

const MEMORY_INSTRUCTION_PROMPT =
  'Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.'
/** 单条记忆文件建议的最大字符数 */
export const MAX_MEMORY_CHARACTER_COUNT = 40000

/** @include 允许加载的文本类扩展名，避免把图片、PDF 等二进制读入记忆 */
const TEXT_FILE_EXTENSIONS = new Set([
  // Markdown 与纯文本
  '.md',
  '.txt',
  '.text',
  // 数据格式
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.csv',
  // Web 前端
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  // JavaScript / TypeScript
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  // Python
  '.py',
  '.pyi',
  '.pyw',
  // Ruby 相关
  '.rb',
  '.erb',
  '.rake',
  // Go
  '.go',
  // Rust
  '.rs',
  // Java / Kotlin / Scala
  '.java',
  '.kt',
  '.kts',
  '.scala',
  // C / C++
  '.c',
  '.cpp',
  '.cc',
  '.cxx',
  '.h',
  '.hpp',
  '.hxx',
  // C#
  '.cs',
  // Swift
  '.swift',
  // Shell 脚本
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.bat',
  '.cmd',
  // 配置文件
  '.env',
  '.ini',
  '.cfg',
  '.conf',
  '.config',
  '.properties',
  // 数据库与查询语言
  '.sql',
  '.graphql',
  '.gql',
  // 协议描述
  '.proto',
  // 前端框架单文件
  '.vue',
  '.svelte',
  '.astro',
  // 模板
  '.ejs',
  '.hbs',
  '.pug',
  '.jade',
  // 其他语言
  '.php',
  '.pl',
  '.pm',
  '.lua',
  '.r',
  '.R',
  '.dart',
  '.ex',
  '.exs',
  '.erl',
  '.hrl',
  '.clj',
  '.cljs',
  '.cljc',
  '.edn',
  '.hs',
  '.lhs',
  '.elm',
  '.ml',
  '.mli',
  '.f',
  '.f90',
  '.f95',
  '.for',
  // 构建相关
  '.cmake',
  '.make',
  '.makefile',
  '.gradle',
  '.sbt',
  // 文档格式
  '.rst',
  '.adoc',
  '.asciidoc',
  '.org',
  '.tex',
  '.latex',
  // 锁文件（多为文本）
  '.lock',
  // 杂项
  '.log',
  '.diff',
  '.patch',
])

/** 单条记忆文件的元数据与正文 */
export type MemoryFileInfo = {
  path: string
  type: MemoryType
  content: string
  /** 通过 @include 引入本文件的上级文件路径 */
  parent?: string
  /** 该规则适用的路径 glob（来自 frontmatter paths） */
  globs?: string[]
  /**
   * 为 true 表示经过自动处理后的 `content` 与磁盘字节不一致（如去掉 HTML 注释、
   * 去掉 frontmatter、截断 MEMORY.md 等）。此时 `rawContent` 保留原始磁盘内容，
   * 供调用方缓存 `isPartialView` 的 readFileState：在缓存中有助于去重与变更检测，
   * 但编辑/写入前仍需显式 Read。
   */
  contentDiffersFromDisk?: boolean
  rawContent?: string
}

/** 判断路径是否落在进程初始工作目录（原始 cwd）之下 */
function pathInOriginalCwd(path: string): boolean {
  return pathInWorkingPath(path, getOriginalCwd())
}

/**
 * 解析原始内容，从 frontmatter 抽出正文与路径 glob 模式。
 * @param rawContent 含 frontmatter 的原始文件内容
 * @returns `paths` 未定义表示无 paths 或等价于全局匹配 `**`
 */
function parseFrontmatterPaths(rawContent: string): {
  content: string
  paths?: string[]
} {
  const { frontmatter, content } = parseFrontmatter(rawContent)

  if (!frontmatter.paths) {
    return { content }
  }

  const patterns = splitPathInFrontmatter(frontmatter.paths)
    .map(pattern => {
      // 去掉 /** 后缀：ignore 库会把「目录」同时匹配该目录及其下所有内容
      return pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern
    })
    .filter((p: string) => p.length > 0)

  // 若全部为 **（全局），视为无 globs（undefined），即规则适用于所有路径
  if (patterns.length === 0 || patterns.every((p: string) => p === '**')) {
    return { content }
  }

  return { content, paths: patterns }
}

/**
 * 从 Markdown 中去除块级 HTML 注释（<!-- ... -->）。
 *
 * 借助 marked 词法分析仅识别块级注释，行内代码、围栏代码块内的注释会保留；
 * 段落内的行内 HTML 注释也保留，适用于独占一行的作者备注。
 *
 * 未闭合的 `<!--`（无对应 `-->`）原样保留，避免笔误导致吞掉后续全文。
 */
export function stripHtmlComments(content: string): {
  content: string
  stripped: boolean
} {
  if (!content.includes('<!--')) {
    return { content, stripped: false }
  }
  // 此处 gfm:false 即可：HTML 块级规则属于 CommonMark
  return stripHtmlCommentsFromTokens(new Lexer({ gfm: false }).lex(content))
}

/** 在已分词的 token 流上删除块级 HTML 注释，拼接回字符串 */
function stripHtmlCommentsFromTokens(tokens: ReturnType<Lexer['lex']>): {
  content: string
  stripped: boolean
} {
  let result = ''
  let stripped = false

  // 合法 HTML 注释片段；非贪婪以便同行多条独立匹配；[\s\S] 可跨行
  const commentSpan = /<!--[\s\S]*?-->/g

  for (const token of tokens) {
    if (token.type === 'html') {
      const trimmed = token.raw.trimStart()
      if (trimmed.startsWith('<!--') && trimmed.includes('-->')) {
        // CommonMark 二类 HTML 块在含 `-->` 的那一行结束，该行 `-->` 后的文字仍属此 token
        const residue = token.raw.replace(commentSpan, '')
        stripped = true
        if (residue.trim().length > 0) {
          // 例如 `<!-- note --> Use bun`：去掉注释后仍有正文则保留
          result += residue
        }
        continue
      }
    }
    result += token.raw
  }

  return { content: result, stripped }
}

/**
 * 将原始记忆文件内容解析为 MemoryFileInfo；纯函数，无 I/O。
 *
 * 若传入 `includeBasePath`，在同一轮词法分析中解析 @include 路径并一并返回，
 * 避免 processMemoryFile 对同一内容二次分词。
 */
function parseMemoryFileContent(
  rawContent: string,
  filePath: string,
  type: MemoryType,
  includeBasePath?: string,
): { info: MemoryFileInfo | null; includePaths: string[] } {
  // 非文本扩展名直接跳过，防止二进制进入记忆
  const ext = extname(filePath).toLowerCase()
  if (ext && !TEXT_FILE_EXTENSIONS.has(ext)) {
    logForDebugging(`Skipping non-text file in @include: ${filePath}`)
    return { info: null, includePaths: [] }
  }

  const { content: withoutFrontmatter, paths } =
    parseFrontmatterPaths(rawContent)

  // 只分词一次：去注释与提取 @include 共用 tokens；gfm:false 避免 ~/ 被当成删除线，
  // 且不影响块级 HTML 注释剥离（CommonMark 规则）
  const hasComment = withoutFrontmatter.includes('<!--')
  const tokens =
    hasComment || includeBasePath !== undefined
      ? new Lexer({ gfm: false }).lex(withoutFrontmatter)
      : undefined

  // 仅当确有注释需剥离时才走 token 重建：marked 在分词时会规范化 \r\n，
  // CRLF 文件经 token.raw 回写会误标 contentDiffersFromDisk
  const strippedContent =
    hasComment && tokens
      ? stripHtmlCommentsFromTokens(tokens).content
      : withoutFrontmatter

  const includePaths =
    tokens && includeBasePath !== undefined
      ? extractIncludePathsFromTokens(tokens, includeBasePath)
      : []

  // AutoMem/TeamMem 入口按行数与字节上限截断
  let finalContent = strippedContent
  if (type === 'AutoMem' || type === 'TeamMem') {
    finalContent = truncateEntrypointContent(strippedContent).content
  }

  // 含 frontmatter 剥离、HTML 注释剥离、MEMORY.md 截断等任一处理
  const contentDiffersFromDisk = finalContent !== rawContent
  return {
    info: {
      path: filePath,
      type,
      content: finalContent,
      globs: paths,
      contentDiffersFromDisk,
      rawContent: contentDiffersFromDisk ? rawContent : undefined,
    },
    includePaths,
  }
}

/** 统一处理读记忆文件失败：预期错误静默，权限问题打点 */
function handleMemoryFileReadError(error: unknown, filePath: string): void {
  const code = getErrnoCode(error)
  // ENOENT：不存在；EISDIR：是目录 — 均属预期
  if (code === 'ENOENT' || code === 'EISDIR') {
    return
  }
  // EACCES 可行动，需记录（不含完整路径，降低隐私风险）
  if (code === 'EACCES') {
    logEvent('tengu_claude_md_permission_error', {
      is_access_error: 1,
      has_home_dir: filePath.includes(getClaudeConfigHomeDir()) ? 1 : 0,
    })
  }
}

/**
 * 异步读取并解析记忆文件；供 processMemoryFile / getMemoryFiles 在目录遍历时大量
 * read（多为 ENOENT）仍让事件循环可响应。传入 `includeBasePath` 时在同一次分词中解析 @include。
 */
async function safelyReadMemoryFileAsync(
  filePath: string,
  type: MemoryType,
  includeBasePath?: string,
): Promise<{ info: MemoryFileInfo | null; includePaths: string[] }> {
  try {
    const fs = getFsImplementation()
    const rawContent = await fs.readFile(filePath, { encoding: 'utf-8' })
    return parseMemoryFileContent(rawContent, filePath, type, includeBasePath)
  } catch (error) {
    handleMemoryFileReadError(error, filePath)
    return { info: null, includePaths: [] }
  }
}

/** marked 词法单元的宽松形状，用于递归遍历提取 @include */
type MarkdownToken = {
  type: string
  text?: string
  href?: string
  tokens?: MarkdownToken[]
  raw?: string
  items?: MarkdownToken[]
}

/**
 * 从已分词的 token 中提取 @path 引用并解析为绝对路径。
 * 普通 html token 跳过，故块注释内的 @ 会被忽略（调用方可能传入剥离前 tokens）。
 */
function extractIncludePathsFromTokens(
  tokens: ReturnType<Lexer['lex']>,
  basePath: string,
): string[] {
  const absolutePaths = new Set<string>()

  /** 从纯文本中提取 @路径并写入 absolutePaths */
  function extractPathsFromText(textContent: string) {
    const includeRegex = /(?:^|\s)@((?:[^\s\\]|\\ )+)/g
    let match
    while ((match = includeRegex.exec(textContent)) !== null) {
      let path = match[1]
      if (!path) continue

      // 去掉 URL 片段（#标题锚点等）
      const hashIndex = path.indexOf('#')
      if (hashIndex !== -1) {
        path = path.substring(0, hashIndex)
      }
      if (!path) continue

      // 还原路径中被转义的空格
      path = path.replace(/\\ /g, ' ')

      // 允许相对、~/、绝对路径等形式
      if (path) {
        const isValidPath =
          path.startsWith('./') ||
          path.startsWith('~/') ||
          (path.startsWith('/') && path !== '/') ||
          (!path.startsWith('@') &&
            !path.match(/^[#%^&*()]+/) &&
            path.match(/^[a-zA-Z0-9._-]/))

        if (isValidPath) {
          const resolvedPath = expandPath(path, dirname(basePath))
          absolutePaths.add(resolvedPath)
        }
      }
    }
  }

  /** 递归遍历 token 树，在 text 与列表项中找 @include */
  function processElements(elements: MarkdownToken[]) {
    for (const element of elements) {
      if (element.type === 'code' || element.type === 'codespan') {
        continue
      }

      // 含注释的 html：去掉注释后若有余文再扫 @（如 `<!-- x --> @./a.md`）；其它 html 整段跳过
      if (element.type === 'html') {
        const raw = element.raw || ''
        const trimmed = raw.trimStart()
        if (trimmed.startsWith('<!--') && trimmed.includes('-->')) {
          const commentSpan = /<!--[\s\S]*?-->/g
          const residue = raw.replace(commentSpan, '')
          if (residue.trim().length > 0) {
            extractPathsFromText(residue)
          }
        }
        continue
      }

      if (element.type === 'text') {
        extractPathsFromText(element.text || '')
      }

      if (element.tokens) {
        processElements(element.tokens)
      }

      if (element.items) {
        processElements(element.items)
      }
    }
  }

  processElements(tokens as MarkdownToken[])
  return [...absolutePaths]
}

/** @include 最大递归深度，防止无限展开 */
const MAX_INCLUDE_DEPTH = 5

/**
 * 判断某 CLAUDE 类记忆路径是否被设置项 `claudeMdExcludes` 排除。
 * 仅对 User / Project / Local 生效；Managed、AutoMem、TeamMem 永不排除。
 *
 * 同时匹配原始路径与 realpath 结果，以正确处理符号链接（如 macOS 上 /tmp → /private/tmp）。
 */
function isClaudeMdExcluded(filePath: string, type: MemoryType): boolean {
  if (type !== 'User' && type !== 'Project' && type !== 'Local') {
    return false
  }

  const patterns = getInitialSettings().claudeMdExcludes
  if (!patterns || patterns.length === 0) {
    return false
  }

  const matchOpts = { dot: true }
  const normalizedPath = filePath.replaceAll('\\', '/')

  // 对绝对路径模式的目录前缀做 realpath，把用户写的 /tmp/... 与实际的 /private/tmp/... 对齐
  const expandedPatterns = resolveExcludePatterns(patterns).filter(
    p => p.length > 0,
  )
  if (expandedPatterns.length === 0) {
    return false
  }

  return picomatch.isMatch(normalizedPath, expandedPatterns, matchOpts)
}

/**
 * 扩展排除 glob：对每个以 `/` 开头的模式，对其静态目录前缀做 realpathSync，
 * 若解析结果不同则追加一条新模式；含 `*` 等通配时只解析通配前的静态前缀。
 */
function resolveExcludePatterns(patterns: string[]): string[] {
  const fs = getFsImplementation()
  const expanded: string[] = patterns.map(p => p.replaceAll('\\', '/'))

  for (const normalized of expanded) {
    // 仅绝对路径模式可解析；纯 glob 如 **/*.md 无文件系统前缀
    if (!normalized.startsWith('/')) {
      continue
    }

    // 第一个通配符之前的静态路径段
    const globStart = normalized.search(/[*?{[]/)
    const staticPrefix =
      globStart === -1 ? normalized : normalized.slice(0, globStart)
    const dirToResolve = dirname(staticPrefix)

    try {
      // 同步 IO：调用链为 isClaudeMdExcluded → processMemoryFile → getMemoryFiles（同步上下文）
      const resolvedDir = fs.realpathSync(dirToResolve).replaceAll('\\', '/')
      if (resolvedDir !== dirToResolve) {
        const resolvedPattern =
          resolvedDir + normalized.slice(dirToResolve.length)
        expanded.push(resolvedPattern)
      }
    } catch {
      // 目录不存在则跳过该模式的解析扩展
    }
  }

  return expanded
}

/**
 * 递归处理记忆文件及其 @include。
 * 返回数组顺序为：当前文件在前，随后各 include 子树按出现顺序展开（子调用同样先父后子）。
 */
export async function processMemoryFile(
  filePath: string,
  type: MemoryType,
  processedPaths: Set<string>,
  includeExternal: boolean,
  depth: number = 0,
  parent?: string,
): Promise<MemoryFileInfo[]> {
  // 已处理或超深度则跳过；规范化路径以统一 Windows 盘符大小写等差异
  const normalizedPath = normalizePathForComparison(filePath)
  if (processedPaths.has(normalizedPath) || depth >= MAX_INCLUDE_DEPTH) {
    return []
  }

  if (isClaudeMdExcluded(filePath, type)) {
    return []
  }

  // 尽早解析符号链接，后续 @include 基于真实路径
  const { resolvedPath, isSymlink } = safeResolvePath(
    getFsImplementation(),
    filePath,
  )

  processedPaths.add(normalizedPath)
  if (isSymlink) {
    processedPaths.add(normalizePathForComparison(resolvedPath))
  }

  const { info: memoryFile, includePaths: resolvedIncludePaths } =
    await safelyReadMemoryFileAsync(filePath, type, resolvedPath)
  if (!memoryFile || !memoryFile.content.trim()) {
    return []
  }

  if (parent) {
    memoryFile.parent = parent
  }

  const result: MemoryFileInfo[] = []

  result.push(memoryFile) // 主文件先入结果，再追加各 include 子树

  for (const resolvedIncludePath of resolvedIncludePaths) {
    const isExternal = !pathInOriginalCwd(resolvedIncludePath)
    if (isExternal && !includeExternal) {
      continue
    }

    const includedFiles = await processMemoryFile(
      resolvedIncludePath,
      type,
      processedPaths,
      includeExternal,
      depth + 1,
      filePath, // 当前文件作为子文件的 parent
    )
    result.push(...includedFiles)
  }

  return result
}

/**
 * 遍历 `.claude/rules/` 及其子目录下的 `.md`，解析为记忆条目。
 * @param rulesDir 规则目录路径
 * @param type 记忆类型（User / Project / Local / Managed 等）
 * @param processedPaths 已处理文件路径集合（可变）
 * @param includeExternal 是否允许包含工作区外的 @include
 * @param conditionalRule true 仅含带 frontmatter paths 的条件规则；false 仅无条件规则
 * @param visitedDirs 已访问目录（防环）
 */
export async function processMdRules({
  rulesDir,
  type,
  processedPaths,
  includeExternal,
  conditionalRule,
  visitedDirs = new Set(),
}: {
  rulesDir: string
  type: MemoryType
  processedPaths: Set<string>
  includeExternal: boolean
  conditionalRule: boolean
  visitedDirs?: Set<string>
}): Promise<MemoryFileInfo[]> {
  if (visitedDirs.has(rulesDir)) {
    return []
  }

  try {
    const fs = getFsImplementation()

    const { resolvedPath: resolvedRulesDir, isSymlink } = safeResolvePath(
      fs,
      rulesDir,
    )

    visitedDirs.add(rulesDir)
    if (isSymlink) {
      visitedDirs.add(resolvedRulesDir)
    }

    const result: MemoryFileInfo[] = []
    let entries: import('fs').Dirent[]
    try {
      entries = await fs.readdir(resolvedRulesDir)
    } catch (e: unknown) {
      const code = getErrnoCode(e)
      if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOTDIR') {
        return []
      }
      throw e
    }

    for (const entry of entries) {
      const entryPath = join(rulesDir, entry.name)
      const { resolvedPath: resolvedEntryPath, isSymlink } = safeResolvePath(
        fs,
        entryPath,
      )

      // 非符号链接用 Dirent 即可；符号链接需 stat 判断指向的是文件还是目录
      const stats = isSymlink ? await fs.stat(resolvedEntryPath) : null
      const isDirectory = stats ? stats.isDirectory() : entry.isDirectory()
      const isFile = stats ? stats.isFile() : entry.isFile()

      if (isDirectory) {
        result.push(
          ...(await processMdRules({
            rulesDir: resolvedEntryPath,
            type,
            processedPaths,
            includeExternal,
            conditionalRule,
            visitedDirs,
          })),
        )
      } else if (isFile && entry.name.endsWith('.md')) {
        const files = await processMemoryFile(
          resolvedEntryPath,
          type,
          processedPaths,
          includeExternal,
        )
        result.push(
          ...files.filter(f => (conditionalRule ? f.globs : !f.globs)),
        )
      }
    }

    return result
  } catch (error) {
    if (error instanceof Error && error.message.includes('EACCES')) {
      logEvent('tengu_claude_rules_md_permission_error', {
        is_access_error: 1,
        has_home_dir: rulesDir.includes(getClaudeConfigHomeDir()) ? 1 : 0,
      })
    }
    return []
  }
}

/**
 * 按优先级聚合全部记忆文件（托管、用户、自 cwd 向上项目/本地、附加目录、AutoMem、TeamMem 等）。
 * 结果经 lodash memoize 缓存；`forceIncludeExternal` 为 true 时用于外部 include 审批扫描。
 */
export const getMemoryFiles = memoize(
  async (forceIncludeExternal: boolean = false): Promise<MemoryFileInfo[]> => {
    const startTime = Date.now()
    logForDiagnosticsNoPII('info', 'memory_files_started')

    const result: MemoryFileInfo[] = []
    const processedPaths = new Set<string>()
    const config = getCurrentProjectConfig()
    const includeExternal =
      forceIncludeExternal ||
      config.hasClaudeMdExternalIncludesApproved ||
      false

    // 托管层最先加载（策略类全局说明）
    const managedClaudeMd = getMemoryPath('Managed')
    result.push(
      ...(await processMemoryFile(
        managedClaudeMd,
        'Managed',
        processedPaths,
        includeExternal,
      )),
    )
    // 托管侧 .claude/rules/*.md
    const managedClaudeRulesDir = getManagedClaudeRulesDir()
    result.push(
      ...(await processMdRules({
        rulesDir: managedClaudeRulesDir,
        type: 'Managed',
        processedPaths,
        includeExternal,
        conditionalRule: false,
      })),
    )

    // 用户全局 CLAUDE.md（需开启 userSettings）
    if (isSettingSourceEnabled('userSettings')) {
      const userClaudeMd = getMemoryPath('User')
      result.push(
        ...(await processMemoryFile(
          userClaudeMd,
          'User',
          processedPaths,
          true, // 用户记忆始终允许外部 @include
        )),
      )
      // ~/.claude/rules/*.md
      const userClaudeRulesDir = getUserClaudeRulesDir()
      result.push(
        ...(await processMdRules({
          rulesDir: userClaudeRulesDir,
          type: 'User',
          processedPaths,
          includeExternal: true,
          conditionalRule: false,
        })),
      )
    }

    // 自 cwd 向上：项目记忆与本地记忆
    const dirs: string[] = []
    const originalCwd = getOriginalCwd()
    let currentDir = originalCwd

    while (currentDir !== parse(currentDir).root) {
      dirs.push(currentDir)
      currentDir = dirname(currentDir)
    }

    // 嵌套 worktree（如 claude -w 下的 .claude/worktrees/<name>/）：向上遍历会经过
    // worktree 根与主仓根，二者都有检入的 CLAUDE.md / rules，会重复。对在主仓工作区内
    // 但位于 worktree 之上的目录跳过 Project 类文件；CLAUDE.local.md 通常只在主仓存在，仍加载。
    // 参见 https://github.com/anthropics/claude-code/issues/29599
    const gitRoot = findGitRoot(originalCwd)
    const canonicalRoot = findCanonicalGitRoot(originalCwd)
    const isNestedWorktree =
      gitRoot !== null &&
      canonicalRoot !== null &&
      normalizePathForComparison(gitRoot) !==
        normalizePathForComparison(canonicalRoot) &&
      pathInWorkingPath(gitRoot, canonicalRoot)

    // 从文件系统根向 cwd 方向处理（reverse 后自顶向下）
    for (const dir of dirs.reverse()) {
      // 嵌套 worktree：跳过「在主仓 canonicalRoot 内、但不在当前 worktree 内」目录上的检入项目文件
      const skipProject =
        isNestedWorktree &&
        pathInWorkingPath(dir, canonicalRoot) &&
        !pathInWorkingPath(dir, gitRoot)

      // CLAUDE.md（项目）
      if (isSettingSourceEnabled('projectSettings') && !skipProject) {
        const projectPath = join(dir, 'CLAUDE.md')
        result.push(
          ...(await processMemoryFile(
            projectPath,
            'Project',
            processedPaths,
            includeExternal,
          )),
        )

        // .claude/CLAUDE.md
        const dotClaudePath = join(dir, '.claude', 'CLAUDE.md')
        result.push(
          ...(await processMemoryFile(
            dotClaudePath,
            'Project',
            processedPaths,
            includeExternal,
          )),
        )

        // .claude/rules/*.md
        const rulesDir = join(dir, '.claude', 'rules')
        result.push(
          ...(await processMdRules({
            rulesDir,
            type: 'Project',
            processedPaths,
            includeExternal,
            conditionalRule: false,
          })),
        )
      }

      // CLAUDE.local.md（本地）
      if (isSettingSourceEnabled('localSettings')) {
        const localPath = join(dir, 'CLAUDE.local.md')
        result.push(
          ...(await processMemoryFile(
            localPath,
            'Local',
            processedPaths,
            includeExternal,
          )),
        )
      }
    }

    // --add-dir 附加目录下的项目记忆（环境变量 CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD）
    // 此处不套 projectSettings：显式 add-dir 视为用户意图；SDK 未指定时 settingSources 可能为空
    if (isEnvTruthy(process.env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD)) {
      const additionalDirs = getAdditionalDirectoriesForClaudeMd()
      for (const dir of additionalDirs) {
        // 附加目录 CLAUDE.md
        const projectPath = join(dir, 'CLAUDE.md')
        result.push(
          ...(await processMemoryFile(
            projectPath,
            'Project',
            processedPaths,
            includeExternal,
          )),
        )

        // 附加目录 .claude/CLAUDE.md
        const dotClaudePath = join(dir, '.claude', 'CLAUDE.md')
        result.push(
          ...(await processMemoryFile(
            dotClaudePath,
            'Project',
            processedPaths,
            includeExternal,
          )),
        )

        // 附加目录 .claude/rules
        const rulesDir = join(dir, '.claude', 'rules')
        result.push(
          ...(await processMdRules({
            rulesDir,
            type: 'Project',
            processedPaths,
            includeExternal,
            conditionalRule: false,
          })),
        )
      }
    }

    // AutoMem 入口 memory.md（功能开关 + 文件存在）
    if (isAutoMemoryEnabled()) {
      const { info: memdirEntry } = await safelyReadMemoryFileAsync(
        getAutoMemEntrypoint(),
        'AutoMem',
      )
      if (memdirEntry) {
        const normalizedPath = normalizePathForComparison(memdirEntry.path)
        if (!processedPaths.has(normalizedPath)) {
          processedPaths.add(normalizedPath)
          result.push(memdirEntry)
        }
      }
    }

    // 团队记忆入口（TEAMMEM 特性）
    if (feature('TEAMMEM') && teamMemPaths!.isTeamMemoryEnabled()) {
      const { info: teamMemEntry } = await safelyReadMemoryFileAsync(
        teamMemPaths!.getTeamMemEntrypoint(),
        'TeamMem',
      )
      if (teamMemEntry) {
        const normalizedPath = normalizePathForComparison(teamMemEntry.path)
        if (!processedPaths.has(normalizedPath)) {
          processedPaths.add(normalizedPath)
          result.push(teamMemEntry)
        }
      }
    }

    const totalContentLength = result.reduce(
      (sum, f) => sum + f.content.length,
      0,
    )

    logForDiagnosticsNoPII('info', 'memory_files_completed', {
      duration_ms: Date.now() - startTime,
      file_count: result.length,
      total_content_length: totalContentLength,
    })

    const typeCounts: Record<string, number> = {}
    for (const f of result) {
      typeCounts[f.type] = (typeCounts[f.type] ?? 0) + 1
    }

    if (!hasLoggedInitialLoad) {
      hasLoggedInitialLoad = true
      logEvent('tengu_claudemd__initial_load', {
        file_count: result.length,
        total_content_length: totalContentLength,
        user_count: typeCounts['User'] ?? 0,
        project_count: typeCounts['Project'] ?? 0,
        local_count: typeCounts['Local'] ?? 0,
        managed_count: typeCounts['Managed'] ?? 0,
        automem_count: typeCounts['AutoMem'] ?? 0,
        ...(feature('TEAMMEM')
          ? { teammem_count: typeCounts['TeamMem'] ?? 0 }
          : {}),
        duration_ms: Date.now() - startTime,
      })
    }

    // 对每个已加载的「说明类」记忆触发 InstructionsLoaded（异步、可观测性）
    // AutoMem/TeamMem 排除：另一套记忆体系，不等同于 CLAUDE.md/rules 说明
    // 仅在 !forceIncludeExternal 时触发：true 分支供外部 include 审批，不应重复打点
    // 每次非 force 的缓存未命中都会消费一次性标记（即使未注册 hook），避免中途注册 hook 后
    // 手动 clear 缓存仍带着过期的 session_start 误触发
    if (!forceIncludeExternal) {
      const eagerLoadReason = consumeNextEagerLoadReason()
      if (eagerLoadReason !== undefined && hasInstructionsLoadedHook()) {
        for (const file of result) {
          if (!isInstructionsMemoryType(file.type)) continue
          const loadReason = file.parent ? 'include' : eagerLoadReason
          void executeInstructionsLoadedHooks(
            file.path,
            file.type,
            loadReason,
            {
              globs: file.globs,
              parentFilePath: file.parent,
            },
          )
        }
      }
    }

    return result
  },
)

/** 是否属于 InstructionsLoaded 钩子所指的「说明类」记忆（非 AutoMem/TeamMem） */
function isInstructionsMemoryType(
  type: MemoryType,
): type is InstructionsMemoryType {
  return (
    type === 'User' ||
    type === 'Project' ||
    type === 'Local' ||
    type === 'Managed'
  )
}

// 下次「急切」getMemoryFiles 时为顶层（非 include）文件上报的加载原因。
// resetGetMemoryFilesCache 在压缩清空缓存时可设为 'compact'，避免 hook 误报为 session_start。
// 一次性：读取后重置为 session_start。
let nextEagerLoadReason: InstructionsLoadReason = 'session_start'

// 下次 memoize 缓存未命中时是否应触发 InstructionsLoaded；初始 true，触发后消费；
// 仅 resetGetMemoryFilesCache 会再次置 true。若只需正确性失效（worktree、设置同步、/memory），
// 应使用 clearMemoryFileCaches，避免多余 hook。
let shouldFireHook = true

/** 消费一次性加载原因；若当前不应触发 hook 则返回 undefined */
function consumeNextEagerLoadReason(): InstructionsLoadReason | undefined {
  if (!shouldFireHook) return undefined
  shouldFireHook = false
  const reason = nextEagerLoadReason
  nextEagerLoadReason = 'session_start'
  return reason
}

/**
 * 清空 `getMemoryFiles` 的 memoize 缓存，不触发 InstructionsLoaded 钩子。
 *
 * 用于仅需正确性失效的场景（如切换 worktree、设置同步、/memory 对话框）。
 * 若说明内容确实重新载入上下文（如压缩 compaction），请用 `resetGetMemoryFilesCache()`。
 */
export function clearMemoryFileCaches(): void {
  // 测试里可能对 getMemoryFiles spyOn，会换掉 memoize 包装，故用可选链
  getMemoryFiles.cache?.clear?.()
}

/**
 * 重置记忆文件缓存并允许下次加载时再次触发 InstructionsLoaded；
 * @param reason 顶层文件上报的加载原因（如压缩后为 `compact`）
 */
export function resetGetMemoryFilesCache(
  reason: InstructionsLoadReason = 'session_start',
): void {
  nextEagerLoadReason = reason
  shouldFireHook = true
  clearMemoryFileCaches()
}

/** 筛选正文超过 `MAX_MEMORY_CHARACTER_COUNT` 的记忆文件（用于体积提示等） */
export function getLargeMemoryFiles(files: MemoryFileInfo[]): MemoryFileInfo[] {
  return files.filter(f => f.content.length > MAX_MEMORY_CHARACTER_COUNT)
}

/**
 * 开启特性 `tengu_moth_copse` 时，findRelevantMemories 预取通过附件带出记忆，
 * MEMORY.md 索引不再注入系统提示。关心「实际进上下文内容」的调用方（如 context 构建、/context 可视化）应经此过滤。
 */
export function filterInjectedMemoryFiles(
  files: MemoryFileInfo[],
): MemoryFileInfo[] {
  const skipMemoryIndex = getFeatureValue_CACHED_MAY_BE_STALE(
    'tengu_moth_copse',
    false,
  )
  if (!skipMemoryIndex) return files
  return files.filter(f => f.type !== 'AutoMem' && f.type !== 'TeamMem')
}

/**
 * 将记忆文件列表拼成注入模型用的单段说明文本（前缀为 `MEMORY_INSTRUCTION_PROMPT`）。
 * @param filter 可选，按记忆类型过滤
 */
export const getClaudeMds = (
  memoryFiles: MemoryFileInfo[],
  filter?: (type: MemoryType) => boolean,
): string => {
  const memories: string[] = []
  const skipProjectLevel = getFeatureValue_CACHED_MAY_BE_STALE(
    'tengu_paper_halyard',
    false,
  )

  for (const file of memoryFiles) {
    if (filter && !filter(file.type)) continue
    if (skipProjectLevel && (file.type === 'Project' || file.type === 'Local'))
      continue
    if (file.content) {
      // 以下 description 为英文，供模型理解文件角色（非代码注释）
      const description =
        file.type === 'Project'
          ? ' (project instructions, checked into the codebase)'
          : file.type === 'Local'
            ? " (user's private project instructions, not checked in)"
            : feature('TEAMMEM') && file.type === 'TeamMem'
              ? ' (shared team memory, synced across the organization)'
              : file.type === 'AutoMem'
                ? " (user's auto-memory, persists across conversations)"
                : " (user's private global instructions for all projects)"

      const content = file.content.trim()
      if (feature('TEAMMEM') && file.type === 'TeamMem') {
        memories.push(
          `Contents of ${file.path}${description}:\n\n<team-memory-content source="shared">\n${content}\n</team-memory-content>`,
        )
      } else {
        memories.push(`Contents of ${file.path}${description}:\n\n${content}`)
      }
    }
  }

  if (memories.length === 0) {
    return ''
  }

  return `${MEMORY_INSTRUCTION_PROMPT}\n\n${memories.join('\n\n')}`
}

/**
 * 收集与 `targetPath` 匹配的托管层与用户层条件规则（嵌套记忆加载的第一阶段）。
 * @param targetPath 用于匹配 frontmatter glob 的目标文件路径
 * @param processedPaths 已处理路径集合（会被修改）
 */
export async function getManagedAndUserConditionalRules(
  targetPath: string,
  processedPaths: Set<string>,
): Promise<MemoryFileInfo[]> {
  const result: MemoryFileInfo[] = []

  // 托管侧条件规则 .claude/rules/*.md
  const managedClaudeRulesDir = getManagedClaudeRulesDir()
  result.push(
    ...(await processConditionedMdRules(
      targetPath,
      managedClaudeRulesDir,
      'Managed',
      processedPaths,
      false,
    )),
  )

  if (isSettingSourceEnabled('userSettings')) {
    // 用户侧条件规则 ~/.claude/rules/*.md
    const userClaudeRulesDir = getUserClaudeRulesDir()
    result.push(
      ...(await processConditionedMdRules(
        targetPath,
        userClaudeRulesDir,
        'User',
        processedPaths,
        true,
      )),
    )
  }

  return result
}

/**
 * 为 cwd 与目标之间某一层级目录加载记忆：CLAUDE.md、无条件 rules、条件 rules。
 * @param dir 当前层目录
 * @param targetPath 条件规则 glob 匹配目标
 * @param processedPaths 已处理路径（会被修改）
 */
export async function getMemoryFilesForNestedDirectory(
  dir: string,
  targetPath: string,
  processedPaths: Set<string>,
): Promise<MemoryFileInfo[]> {
  const result: MemoryFileInfo[] = []

  // 项目根级 CLAUDE.md 与 .claude/CLAUDE.md
  if (isSettingSourceEnabled('projectSettings')) {
    const projectPath = join(dir, 'CLAUDE.md')
    result.push(
      ...(await processMemoryFile(
        projectPath,
        'Project',
        processedPaths,
        false,
      )),
    )
    const dotClaudePath = join(dir, '.claude', 'CLAUDE.md')
    result.push(
      ...(await processMemoryFile(
        dotClaudePath,
        'Project',
        processedPaths,
        false,
      )),
    )
  }

  // CLAUDE.local.md
  if (isSettingSourceEnabled('localSettings')) {
    const localPath = join(dir, 'CLAUDE.local.md')
    result.push(
      ...(await processMemoryFile(localPath, 'Local', processedPaths, false)),
    )
  }

  const rulesDir = join(dir, '.claude', 'rules')

  // 本层无条件 rules（此前未在全局 eager 中加载）；单独 Set 避免把条件规则文件标为已处理
  const unconditionalProcessedPaths = new Set(processedPaths)
  result.push(
    ...(await processMdRules({
      rulesDir,
      type: 'Project',
      processedPaths: unconditionalProcessedPaths,
      includeExternal: false,
      conditionalRule: false,
    })),
  )

  // 本层条件 rules（与 targetPath 匹配）
  result.push(
    ...(await processConditionedMdRules(
      targetPath,
      rulesDir,
      'Project',
      processedPaths,
      false,
    )),
  )

  // 后续目录需继承本层无条件规则已处理路径，避免重复加载
  for (const path of unconditionalProcessedPaths) {
    processedPaths.add(path)
  }

  return result
}

/**
 * 自根到 cwd 的某一 cwd 层级目录上，仅加载条件 rules（无条件规则已在 eager 阶段加载）。
 */
export async function getConditionalRulesForCwdLevelDirectory(
  dir: string,
  targetPath: string,
  processedPaths: Set<string>,
): Promise<MemoryFileInfo[]> {
  const rulesDir = join(dir, '.claude', 'rules')
  return processConditionedMdRules(
    targetPath,
    rulesDir,
    'Project',
    processedPaths,
    false,
  )
}

/**
 * 在 `rulesDir` 下遍历 `.md`，仅保留 frontmatter paths 与 `targetPath` 匹配的条件规则。
 */
export async function processConditionedMdRules(
  targetPath: string,
  rulesDir: string,
  type: MemoryType,
  processedPaths: Set<string>,
  includeExternal: boolean,
): Promise<MemoryFileInfo[]> {
  const conditionedRuleMdFiles = await processMdRules({
    rulesDir,
    type,
    processedPaths,
    includeExternal,
    conditionalRule: true,
  })

  return conditionedRuleMdFiles.filter(file => {
    if (!file.globs || file.globs.length === 0) {
      return false
    }

    // Project：glob 相对「含 .claude 的项目目录」；Managed/User：相对进程原始 cwd
    const baseDir =
      type === 'Project'
        ? dirname(dirname(rulesDir)) // .claude 的父目录即项目根
        : getOriginalCwd()

    const relativePath = isAbsolute(targetPath)
      ? relative(baseDir, targetPath)
      : targetPath
    // ignore() 对空串、`../` 逃出基路径、以及绝对路径会抛错；跨盘时 relative 也可能得绝对路径
    if (
      !relativePath ||
      relativePath.startsWith('..') ||
      isAbsolute(relativePath)
    ) {
      return false
    }
    return ignore().add(file.globs).ignores(relativePath)
  })
}

/** 落在原始 cwd 外的 @include 目标及其父文件 */
export type ExternalClaudeMdInclude = {
  path: string
  parent: string
}

/** 列出非 User 类型记忆中、由 @include 引入且路径在原始 cwd 外的条目 */
export function getExternalClaudeMdIncludes(
  files: MemoryFileInfo[],
): ExternalClaudeMdInclude[] {
  const externals: ExternalClaudeMdInclude[] = []
  for (const file of files) {
    if (file.type !== 'User' && file.parent && !pathInOriginalCwd(file.path)) {
      externals.push({ path: file.path, parent: file.parent })
    }
  }
  return externals
}

/** 是否存在需用户知晓的外部 @include */
export function hasExternalClaudeMdIncludes(files: MemoryFileInfo[]): boolean {
  return getExternalClaudeMdIncludes(files).length > 0
}

/** 是否应展示「外部 include」警告（未同意且未展示过，且实际存在外部 include） */
export async function shouldShowClaudeMdExternalIncludesWarning(): Promise<boolean> {
  const config = getCurrentProjectConfig()
  if (
    config.hasClaudeMdExternalIncludesApproved ||
    config.hasClaudeMdExternalIncludesWarningShown
  ) {
    return false
  }

  return hasExternalClaudeMdIncludes(await getMemoryFiles(true))
}

/**
 * 判断路径是否为记忆相关文件：任意位置的 CLAUDE.md / CLAUDE.local.md，或 `.claude/rules/` 下 `.md`。
 */
export function isMemoryFilePath(filePath: string): boolean {
  const name = basename(filePath)

  if (name === 'CLAUDE.md' || name === 'CLAUDE.local.md') {
    return true
  }

  // .claude/rules/ 下的 .md
  if (
    name.endsWith('.md') &&
    filePath.includes(`${sep}.claude${sep}rules${sep}`)
  ) {
    return true
  }

  return false
}

/**
 * 合并标准发现与 `readFileState` 中的记忆路径：
 * - `getMemoryFiles` 结果中非空正文的路径
 * - 缓存键中符合 `isMemoryFilePath` 的路径（含子目录）
 */
export function getAllMemoryFilePaths(
  files: MemoryFileInfo[],
  readFileState: FileStateCache,
): string[] {
  const paths = new Set<string>()
  for (const file of files) {
    if (file.content.trim().length > 0) {
      paths.add(file.path)
    }
  }

  // readFileState 中已读过的路径（含子目录），按记忆文件名模式并入
  for (const filePath of cacheKeys(readFileState)) {
    if (isMemoryFilePath(filePath)) {
      paths.add(filePath)
    }
  }

  return Array.from(paths)
}
