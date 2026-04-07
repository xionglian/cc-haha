/**
 * @file 团队记忆路径、开关与写入安全校验
 *
 * ## 职责
 * - 在自动记忆目录下提供 **`team/` 子目录**路径及 `team/MEMORY.md` 入口。
 * - `isTeamMemoryEnabled()`：团队记忆是否开启（依赖自动记忆已开 + GrowthBook 标志）。
 * - **路径安全**：对「写入团队目录」的路径做 `resolve` + **真实路径 symlink 解析**，
 *   防止通过 `..` 或目录内 symlink 写到团队沙箱外（PSR M22186 等）。
 *
 * ## 怎么用
 * - 展示或拼接团队记忆目录：`getTeamMemPath()`（带尾部分隔符）、`getTeamMemEntrypoint()`。
 * - 快速判断路径是否在团队目录内（不访问磁盘解析 symlink）：`isTeamMemPath(filePath)`。
 * - 写入前必须异步校验：`validateTeamMemWritePath(absoluteFilePath)` 或
 *   `validateTeamMemKey(relativeKey)`（服务端传来的相对键）。失败抛 `PathTraversalError`。
 * - 判断「是否应按团队记忆规则处理该文件」：`isTeamMemFile(path)`（路径 + 开关）。
 *
 * ## 与 paths.ts 关系
 * `getTeamMemPath()` 基于 `getAutoMemPath()` 拼接，团队记忆不能脱离自动记忆单独存在。
 *
 * ## 错误类型
 * `PathTraversalError`：恶意或无法验证的路径；调用方应拒绝写入并打日志，而非吞掉。
 */
import { lstat, realpath } from 'fs/promises'
import { dirname, join, resolve, sep } from 'path'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
import { getErrnoCode } from '../utils/errors.js'
import { getAutoMemPath, isAutoMemoryEnabled } from './paths.js'

/**
 * 路径校验发现遍历或注入尝试时抛出的错误。
 */
export class PathTraversalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PathTraversalError'
  }
}

/**
 * 通过拒绝危险模式来净化路径键。
 * 检查空字节、URL 编码的遍历片段及其他注入向量。
 * 返回净化后的字符串，否则抛出 PathTraversalError。
 */
function sanitizePathKey(key: string): string {
  // 空字节可能在基于 C 的系统调用中截断路径
  if (key.includes('\0')) {
    throw new PathTraversalError(`Null byte in path key: "${key}"`)
  }
  // URL 编码的遍历（如 %2e%2e%2f = ../）
  let decoded: string
  try {
    decoded = decodeURIComponent(key)
  } catch {
    // 错误的百分号编码（如 %ZZ、单独的 %）— 非合法 URL 编码，
    // 故不存在 URL 编码型遍历
    decoded = key
  }
  if (decoded !== key && (decoded.includes('..') || decoded.includes('/'))) {
    throw new PathTraversalError(`URL-encoded traversal in path key: "${key}"`)
  }
  // Unicode 规范化攻击：全角 ．．／（U+FF0E U+FF0F）在 NFKC 下规范化为 ASCII ../。
  // path.resolve/fs.writeFile 将其视为字面字节（非分隔符），但下游或文件系统可能规范化 —
  // 为纵深防御予以拒绝（PSR M22187 向量 4）。
  const normalized = key.normalize('NFKC')
  if (
    normalized !== key &&
    (normalized.includes('..') ||
      normalized.includes('/') ||
      normalized.includes('\\') ||
      normalized.includes('\0'))
  ) {
    throw new PathTraversalError(
      `Unicode-normalized traversal in path key: "${key}"`,
    )
  }
  // 拒绝反斜杠（Windows 路径分隔符，可用作遍历向量）
  if (key.includes('\\')) {
    throw new PathTraversalError(`Backslash in path key: "${key}"`)
  }
  // 拒绝绝对路径
  if (key.startsWith('/')) {
    throw new PathTraversalError(`Absolute path key: "${key}"`)
  }
  return key
}

/**
 * 是否启用团队记忆相关能力。
 * 团队记忆是自动记忆的子目录，故必须先启用自动记忆。
 * 这样当通过环境变量或设置关闭自动记忆时，所有团队记忆消费方
 *（提示、内容注入、同步监视、文件检测）行为一致。
 */
export function isTeamMemoryEnabled(): boolean {
  if (!isAutoMemoryEnabled()) {
    return false
  }
  return getFeatureValue_CACHED_MAY_BE_STALE('tengu_herring_clock', false)
}

/**
 * 返回团队记忆路径：<memoryBase>/projects/<sanitized-project-root>/memory/team/
 * 位于自动记忆目录子目录下，按项目划分作用域。
 */
export function getTeamMemPath(): string {
  return (join(getAutoMemPath(), 'team') + sep).normalize('NFC')
}

/**
 * 返回团队记忆入口：<memoryBase>/projects/<sanitized-project-root>/memory/team/MEMORY.md
 * 位于自动记忆目录子目录下，按项目划分作用域。
 */
export function getTeamMemEntrypoint(): string {
  return join(getAutoMemPath(), 'team', 'MEMORY.md')
}

/**
 * 解析路径最深已存在祖先上的符号链接。
 * 目标文件可能尚不存在（即将创建），因此向上遍历目录树直到 realpath() 成功，
 * 再把未存在的尾部拼回已解析的祖先路径。
 *
 * 安全（PSR M22186）：path.resolve() 不会解析符号链接。攻击者若在 teamDir 内
 * 放置指向外部的 symlink（如 ~/.ssh/authorized_keys），仅基于 resolve() 的包含检查会通过。
 * 对最深已存在祖先使用 realpath()，确保比较的是真实文件系统位置，而非符号路径。
 *
 */
async function realpathDeepestExisting(absolutePath: string): Promise<string> {
  const tail: string[] = []
  let current = absolutePath
  // 向上直到 realpath 成功。ENOENT 表示该段尚不存在；将其压入尾部再试父目录。
  // ENOTDIR 表示路径中间有非目录组件；弹出并重试以便对祖先 realpath 检测 symlink 逃逸。
  // 循环在到达文件系统根时结束（dirname('/') === '/'）。
  for (
    let parent = dirname(current);
    current !== parent;
    parent = dirname(current)
  ) {
    try {
      const realCurrent = await realpath(current)
      // 按相反顺序（先弹出最深）拼回未存在的尾部
      return tail.length === 0
        ? realCurrent
        : join(realCurrent, ...tail.reverse())
    } catch (e: unknown) {
      const code = getErrnoCode(e)
      if (code === 'ENOENT') {
        // 可能确实不存在（可安全向上）或是目标不存在的悬空 symlink。
        // 悬空 symlink 是攻击面：writeFile 会跟随链接在 teamDir 外创建目标。
        // lstat 可区分：对悬空 symlink（链接项本身存在）成功，对真正不存在路径返回 ENOENT。
        try {
          const st = await lstat(current)
          if (st.isSymbolicLink()) {
            throw new PathTraversalError(
              `Dangling symlink detected (target does not exist): "${current}"`,
            )
          }
          // lstat 成功但不是 symlink — realpath 的 ENOENT 由祖先中的悬空 symlink 引起，继续向上查找。
        } catch (lstatErr: unknown) {
          if (lstatErr instanceof PathTraversalError) {
            throw lstatErr
          }
          // lstat 也失败（真正不存在或不可访问）— 可安全向上。
        }
      } else if (code === 'ELOOP') {
        // 符号链接环 — 文件系统损坏或恶意状态。
        throw new PathTraversalError(
          `Symlink loop detected in path: "${current}"`,
        )
      } else if (code !== 'ENOTDIR' && code !== 'ENAMETOOLONG') {
        // EACCES、EIO 等 — 无法验证包含关系。失败关闭：包装为 PathTraversalError，
        // 让调用方跳过该条目而非整批中止。
        throw new PathTraversalError(
          `Cannot verify path containment (${code}): "${current}"`,
        )
      }
      tail.push(current.slice(parent.length + sep.length))
      current = parent
    }
  }
  // 到达根仍未找到已存在祖先（罕见 — 根通常存在）。回退为输入；包含检查将拒绝。
  return absolutePath
}

/**
 * 判断经解析（含 symlink）的真实路径是否落在真实团队记忆目录内。
 * 两侧均 realpath，比较的是规范文件系统位置。
 *
 * 若 teamDir 不存在则返回 true（跳过检查）。这是安全的：
 * symlink 逃逸需要 teamDir 内已存在 symlink，因而需要 teamDir 已存在。
 * 无目录则无 symlink，首遍字符串级包含检查已足够。
 */
async function isRealPathWithinTeamDir(
  realCandidate: string,
): Promise<boolean> {
  let realTeamDir: string
  try {
    // getTeamMemPath() 含尾部分隔符；部分平台 realpath() 不接受尾部，需去掉。
    realTeamDir = await realpath(getTeamMemPath().replace(/[/\\]+$/, ''))
  } catch (e: unknown) {
    const code = getErrnoCode(e)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      // 团队目录不存在 — 不可能 symlink 逃逸，跳过检查。
      return true
    }
    // 意外错误（EACCES、EIO）— 失败关闭。
    return false
  }
  if (realCandidate === realTeamDir) {
    return true
  }
  // 前缀攻击防护：前缀后必须有分隔符，避免 "/foo/team-evil" 匹配 "/foo/team"。
  return realCandidate.startsWith(realTeamDir + sep)
}

/**
 * 判断解析后的绝对路径是否在团队记忆目录内。
 * 使用 path.resolve() 转相对路径并消除遍历段。
 * 不解析 symlink — 写入校验请用含 symlink 解析的 validateTeamMemWritePath()
 * 或 validateTeamMemKey()。
 */
export function isTeamMemPath(filePath: string): boolean {
  // 安全：resolve() 转为绝对路径并消除 .. 段，防止路径遍历（如 "team/../../etc/passwd"）
  const resolvedPath = resolve(filePath)
  const teamDir = getTeamMemPath()
  return resolvedPath.startsWith(teamDir)
}

/**
 * 校验绝对文件路径是否可安全写入团队记忆目录。
 * 有效则返回解析后的绝对路径。
 * 若含注入向量、经 .. 段逃出目录或通过 symlink 逃逸（PSR M22186），抛出 PathTraversalError。
 */
export async function validateTeamMemWritePath(
  filePath: string,
): Promise<string> {
  if (filePath.includes('\0')) {
    throw new PathTraversalError(`Null byte in path: "${filePath}"`)
  }
  // 第一遍：规范化 .. 段并做字符串级包含检查。
  // 在触碰文件系统前快速拒绝明显遍历尝试。
  const resolvedPath = resolve(filePath)
  const teamDir = getTeamMemPath()
  // 前缀攻击防护：teamDir 已由 getTeamMemPath 以 sep 结尾，故 "team-evil/" 不会匹配 "team/"
  if (!resolvedPath.startsWith(teamDir)) {
    throw new PathTraversalError(
      `Path escapes team memory directory: "${filePath}"`,
    )
  }
  // 第二遍：对最深已存在祖先解析 symlink，确认真实路径仍在真实团队目录内。
  // 捕获仅凭 path.resolve() 无法发现的基于 symlink 的逃逸。
  const realPath = await realpathDeepestExisting(resolvedPath)
  if (!(await isRealPathWithinTeamDir(realPath))) {
    throw new PathTraversalError(
      `Path escapes team memory directory via symlink: "${filePath}"`,
    )
  }
  return resolvedPath
}

/**
 * 针对团队记忆目录校验来自服务器的相对路径键。
 * 净化键、与团队目录拼接、对最深已存在祖先解析 symlink，并对真实团队目录做包含验证。
 * 返回解析后的绝对路径。
 * 若键恶意（PSR M22186）抛出 PathTraversalError。
 */
export async function validateTeamMemKey(relativeKey: string): Promise<string> {
  sanitizePathKey(relativeKey)
  const teamDir = getTeamMemPath()
  const fullPath = join(teamDir, relativeKey)
  // 第一遍：规范化 .. 段并做字符串级包含检查。
  const resolvedPath = resolve(fullPath)
  if (!resolvedPath.startsWith(teamDir)) {
    throw new PathTraversalError(
      `Key escapes team memory directory: "${relativeKey}"`,
    )
  }
  // 第二遍：解析 symlink 并验证真实包含关系。
  const realPath = await realpathDeepestExisting(resolvedPath)
  if (!(await isRealPathWithinTeamDir(realPath))) {
    throw new PathTraversalError(
      `Key escapes team memory directory via symlink: "${relativeKey}"`,
    )
  }
  return resolvedPath
}

/**
 * 判断文件路径是否在团队记忆目录内且团队记忆已启用。
 */
export function isTeamMemFile(filePath: string): boolean {
  return isTeamMemoryEnabled() && isTeamMemPath(filePath)
}
