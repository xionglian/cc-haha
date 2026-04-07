/**
 * @file 自动记忆路径解析与开关
 *
 * ## 职责
 * 解析「自动记忆」目录的**绝对路径**（含尾部路径分隔符）、入口文件 `MEMORY.md`、
 * KAIROS 模式下的**按日日志路径**，并实现 `isAutoMemPath()` 等用于**读写白名单 /
 * UI 折叠**的判断。同时集中维护 `isAutoMemoryEnabled()`、`isExtractModeActive()` 等
 * 与记忆功能总开关相关的逻辑。
 *
 * ## 路径解析顺序（getAutoMemPath）
 * 1. 环境变量 `CLAUDE_COWORK_MEMORY_PATH_OVERRIDE`（完整目录，不展开 `~`）
 * 2. settings 里 `autoMemoryDirectory`（仅 policy/flag/local/user，**不含** projectSettings；可 `~/`）
 * 3. `{getMemoryBaseDir()}/projects/{sanitize(规范git根或项目根)}/memory/` + 尾部分隔符
 *
 * ## 怎么用
 * - 需要「当前项目记忆写到哪里」：调用 `getAutoMemPath()` / `getAutoMemEntrypoint()`。
 * - 需要「某绝对路径是否属于自动记忆」：`isAutoMemPath(absolutePath)`（内部 normalize）。
 * - 需要「是否允许整套自动记忆逻辑」：`isAutoMemoryEnabled()`（env、SIMPLE、CCR、settings 链）。
 * - 助手按日写日志：`getAutoMemDailyLogPath(date?)`。
 * - Cowork/SDK 判断是否覆盖路径：`hasAutoMemPathOverride()`。
 *
 * ## 安全注意
 * `validateMemoryPath` 拒绝相对路径、过短根路径、UNC、空字节等；project 级 settings
 * 不能配置 `autoMemoryDirectory`，防止恶意仓库把记忆目录指到 `~/.ssh` 等。
 *
 * ## 性能
 * `getAutoMemPath` 用 lodash `memoize`，键为 `getProjectRoot()`，避免 UI 热路径反复读 settings。
 */
import memoize from 'lodash-es/memoize.js'
import { homedir } from 'os'
import { isAbsolute, join, normalize, sep } from 'path'
import {
  getIsNonInteractiveSession,
  getProjectRoot,
} from '../bootstrap/state.js'
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../services/analytics/growthbook.js'
import {
  getClaudeConfigHomeDir,
  isEnvDefinedFalsy,
  isEnvTruthy,
} from '../utils/envUtils.js'
import { findCanonicalGitRoot } from '../utils/git.js'
import { sanitizePath } from '../utils/path.js'
import {
  getInitialSettings,
  getSettingsForSource,
} from '../utils/settings/settings.js'

/**
 * 是否启用自动记忆相关能力（memdir、智能体记忆、过往会话搜索）。
 * 默认开启。优先级链（先出现的生效）：
 *   1. 环境变量 CLAUDE_CODE_DISABLE_AUTO_MEMORY（1/true → 关，0/false → 开）
 *   2. CLAUDE_CODE_SIMPLE（--bare）→ 关
 *   3. 无持久化存储的 CCR → 关（未设置 CLAUDE_CODE_REMOTE_MEMORY_DIR）
 *   4. settings.json 中的 autoMemoryEnabled（支持项目级关闭）
 *   5. 默认：开启
 */
export function isAutoMemoryEnabled(): boolean {
  const envVal = process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY
  if (isEnvTruthy(envVal)) {
    return false
  }
  if (isEnvDefinedFalsy(envVal)) {
    return true
  }
  // --bare / SIMPLE：prompts.ts 已通过 SIMPLE 早退从系统提示中去掉记忆段；
  // 此闸门关闭另一半（extractMemories 回合结束分支、autoDream、/remember、/dream、团队同步）。
  if (isEnvTruthy(process.env.CLAUDE_CODE_SIMPLE)) {
    return false
  }
  if (
    isEnvTruthy(process.env.CLAUDE_CODE_REMOTE) &&
    !process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR
  ) {
    return false
  }
  const settings = getInitialSettings()
  if (settings.autoMemoryEnabled !== undefined) {
    return settings.autoMemoryEnabled
  }
  return true
}

/**
 * 本会话是否会运行抽取记忆的背景智能体。
 *
 * 主智能体提示无论此闸门如何都包含完整保存说明 — 主智能体若已写记忆，
 * 背景智能体会跳过该区间（extractMemories.ts 的 hasMemoryWritesSince）；否则由背景智能体补漏。
 *
 * 调用方还须用 feature('EXTRACT_MEMORIES') 再闸 — 该判断不能放进本辅助函数，
 * 因为 feature() 仅在直接用于 `if` 条件时才会被摇树优化掉未用分支。
 */
export function isExtractModeActive(): boolean {
  if (!getFeatureValue_CACHED_MAY_BE_STALE('tengu_passport_quail', false)) {
    return false
  }
  return (
    !getIsNonInteractiveSession() ||
    getFeatureValue_CACHED_MAY_BE_STALE('tengu_slate_thimble', false)
  )
}

/**
 * 返回持久化记忆的基目录。
 * 解析顺序：
 *   1. 环境变量 CLAUDE_CODE_REMOTE_MEMORY_DIR（CCR 中显式覆盖）
 *   2. ~/.claude（默认配置主目录）
 */
export function getMemoryBaseDir(): string {
  if (process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR) {
    return process.env.CLAUDE_CODE_REMOTE_MEMORY_DIR
  }
  return getClaudeConfigHomeDir()
}

const AUTO_MEM_DIRNAME = 'memory'
const AUTO_MEM_ENTRYPOINT_NAME = 'MEMORY.md'

/**
 * 规范化并校验候选自动记忆目录路径。
 *
 * 安全：拒绝作为读白名单根危险的路径，或 normalize() 无法充分解析的路径：
 * - 相对路径（!isAbsolute）：如 "../foo" — 会相对 CWD 解析
 * - 根/近根（长度 < 3）：strip 后 "/" 成 ""；"/a" 过短
 * - Windows 盘符根（C: 正则）：strip 后 "C:\" 成 "C:"
 * - UNC（\\server\share）：网络路径 — 信任边界不透明
 * - 空字节：normalize() 后仍存在，可能在系统调用中被截断
 *
 * 返回带恰好一个尾部分隔符的规范化路径；
 * 未设置/空/被拒则返回 undefined。
 */
function validateMemoryPath(
  raw: string | undefined,
  expandTilde: boolean,
): string | undefined {
  if (!raw) {
    return undefined
  }
  let candidate = raw
  // settings.json 中的路径支持 ~/ 展开（便于用户）。环境变量覆盖不支持
  //（由 Cowork/SDK 程序化设置，应始终传绝对路径）。单独的 "~"、"~/"、"~/."、"~/.." 等
  // 不展开 — 否则 isAutoMemPath() 可能匹配整个 $HOME 或其父目录（与 "/" 或 "C:\" 同类风险）。
  if (
    expandTilde &&
    (candidate.startsWith('~/') || candidate.startsWith('~\\'))
  ) {
    const rest = candidate.slice(2)
    // 拒绝展开后会落到 $HOME 或其祖先的平凡余下部分。
    // normalize('') = '.'，normalize('.') = '.'，normalize('foo/..') = '.'，
    // normalize('..') = '..'，normalize('foo/../..') = '..'
    const restNorm = normalize(rest || '.')
    if (restNorm === '.' || restNorm === '..') {
      return undefined
    }
    candidate = join(homedir(), rest)
  }
  // normalize() 可能保留尾部分隔符；先去掉再补恰好一个，以符合 getAutoMemPath() 的尾部约定
  const normalized = normalize(candidate).replace(/[/\\]+$/, '')
  if (
    !isAbsolute(normalized) ||
    normalized.length < 3 ||
    /^[A-Za-z]:$/.test(normalized) ||
    normalized.startsWith('\\\\') ||
    normalized.startsWith('//') ||
    normalized.includes('\0')
  ) {
    return undefined
  }
  return (normalized + sep).normalize('NFC')
}

/**
 * 通过环境变量对完整自动记忆目录路径的直接覆盖。
 * 设置后 getAutoMemPath()/getAutoMemEntrypoint() 直接返回该路径，
 * 而不再计算 `{base}/projects/{sanitized-cwd}/memory/`。
 *
 * Cowork 用以把记忆重定向到按空间挂载的卷；否则每会话 cwd（含 VM 进程名）
 * 会为每次会话生成不同项目键。
 */
function getAutoMemPathOverride(): string | undefined {
  return validateMemoryPath(
    process.env.CLAUDE_COWORK_MEMORY_PATH_OVERRIDE,
    false,
  )
}

/**
 * settings.json 对完整自动记忆目录路径的覆盖。
 * 支持 ~/ 展开以方便用户。
 *
 * 安全：有意排除 projectSettings（提交到仓库的 .claude/settings.json）—
 * 否则恶意仓库可设 autoMemoryDirectory: "~/.ssh"，借 filesystem.ts 的写入豁免
 *（在 isAutoMemPath() 匹配且 hasAutoMemPathOverride() 为 false 时触发）静默写入敏感目录。
 * 与 hasSkipDangerousModePermissionPrompt() 等同一模式。
 */
function getAutoMemPathSetting(): string | undefined {
  const dir =
    getSettingsForSource('policySettings')?.autoMemoryDirectory ??
    getSettingsForSource('flagSettings')?.autoMemoryDirectory ??
    getSettingsForSource('localSettings')?.autoMemoryDirectory ??
    getSettingsForSource('userSettings')?.autoMemoryDirectory
  return validateMemoryPath(dir, true)
}

/**
 * 检查 CLAUDE_COWORK_MEMORY_PATH_OVERRIDE 是否设为有效覆盖。
 * 用作 SDK 调用方已显式接入自动记忆机制的信号 — 例如自定义系统提示替换默认时
 * 是否仍注入记忆提示。
 */
export function hasAutoMemPathOverride(): boolean {
  return getAutoMemPathOverride() !== undefined
}

/**
 * 若存在则返回规范 git 仓库根，否则回退到稳定项目根。
 * 使用 findCanonicalGitRoot 使同一仓库的所有 worktree 共用一套自动记忆目录（anthropics/claude-code#24382）。
 */
function getAutoMemBase(): string {
  return findCanonicalGitRoot(getProjectRoot()) ?? getProjectRoot()
}

/**
 * 返回自动记忆目录路径。
 *
 * 解析顺序：
 *   1. 环境变量 CLAUDE_COWORK_MEMORY_PATH_OVERRIDE（完整路径覆盖，Cowork 使用）
 *   2. settings.json 中的 autoMemoryDirectory（仅可信来源：policy/local/user）
 *   3. <memoryBase>/projects/<sanitized-git-root>/memory/
 *      其中 memoryBase 由 getMemoryBaseDir() 解析
 *
 * 已 memoize：渲染路径调用方（collapseReadSearchGroups → isAutoManagedMemoryFile）
 * 在每条 tool-use 消息、每次 Messages 重渲染时触发；每次未命中代价为
 * getSettingsForSource × 4 → parseSettingsFile（realpathSync + readFileSync）。
 * 以 projectRoot 为键，便于测试中块内改 mock 时重算；
 * 生产环境中环境变量/settings.json/CLAUDE_CONFIG_DIR 在会话内稳定，并由每测 cache.clear 覆盖。
 */
export const getAutoMemPath = memoize(
  (): string => {
    const override = getAutoMemPathOverride() ?? getAutoMemPathSetting()
    if (override) {
      return override
    }
    const projectsDir = join(getMemoryBaseDir(), 'projects')
    return (
      join(projectsDir, sanitizePath(getAutoMemBase()), AUTO_MEM_DIRNAME) + sep
    ).normalize('NFC')
  },
  () => getProjectRoot(),
)

/**
 * 返回给定日期（默认今天）的每日日志文件路径。
 * 形式：<autoMemPath>/logs/YYYY/MM/YYYY-MM-DD.md
 *
 * 助手模式（feature('KAIROS')）使用：不把 MEMORY.md 当活索引维护，
 * 智能体工作时向按日期命名的日志文件追加。夜间单独的 /dream 技能再将日志提炼为
 * 主题文件 + MEMORY.md。
 */
export function getAutoMemDailyLogPath(date: Date = new Date()): string {
  const yyyy = date.getFullYear().toString()
  const mm = (date.getMonth() + 1).toString().padStart(2, '0')
  const dd = date.getDate().toString().padStart(2, '0')
  return join(getAutoMemPath(), 'logs', yyyy, mm, `${yyyy}-${mm}-${dd}.md`)
}

/**
 * 返回自动记忆入口文件（自动记忆目录内的 MEMORY.md）。
 * 解析顺序与 getAutoMemPath() 相同。
 */
export function getAutoMemEntrypoint(): string {
  return join(getAutoMemPath(), AUTO_MEM_ENTRYPOINT_NAME)
}

/**
 * 判断绝对路径是否在自动记忆目录内。
 *
 * 设置 CLAUDE_COWORK_MEMORY_PATH_OVERRIDE 时，与 env 覆盖目录比对。
 * 注意：此处为 true 并不意味有写权限 — filesystem.ts 的写入豁免在
 * !hasAutoMemPathOverride() 时才生效（用于绕过 DANGEROUS_DIRECTORIES）。
 *
 * settings.json 的 autoMemoryDirectory 会获得写入豁免：来自可信设置源的显式选择
 *（已排除 projectSettings — 见 getAutoMemPathSetting），且此时 hasAutoMemPathOverride() 仍为 false。
 */
export function isAutoMemPath(absolutePath: string): boolean {
  // 安全：规范化路径，防止通过 .. 段绕过路径遍历检查
  const normalizedPath = normalize(absolutePath)
  return normalizedPath.startsWith(getAutoMemPath())
}
