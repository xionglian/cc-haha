/**
 * @file 记忆「新鲜度」辅助（面向模型与 UI 文案）
 *
 * ## 职责
 * 根据文件 `mtimeMs` 计算距今天数、人类可读年龄，以及可选的**陈旧度提醒**英文句子
 *（供 system-reminder 或工具输出旁注）。不改变磁盘上的记忆内容。
 *
 * ## 怎么用
 * - `memoryAgeDays(mtimeMs)`：整数天，当天为 0；用于阈值判断。
 * - `memoryAge(mtimeMs)`：返回 `today` / `yesterday` / `N days ago`（当前为英文，供模型读）。
 * - `memoryFreshnessText(mtimeMs)`：超过 1 天返回一段提醒正文；≤1 天返回 `''`，避免噪音。
 * - `memoryFreshnessNote(mtimeMs)`：在 `memoryFreshnessText` 外包一层 `<system-reminder>`；
 *   适合 **FileReadTool** 等未统一包外层 reminder 的调用方。
 *
 * ## 动机
 * 模型对 ISO 时间戳不敏感；「已 47 天」更易触发「先核对再断言」的行为。
 * 与 `findRelevantMemories` 返回的 `mtimeMs` 衔接使用。
 */

/**
 * 自 mtime 起经过的天数。向下取整 — 当天为 0，昨天为 1，更早为 2+。
 * 负值输入（未来 mtime、时钟漂移）钳制为 0。
 */
export function memoryAgeDays(mtimeMs: number): number {
  return Math.max(0, Math.floor((Date.now() - mtimeMs) / 86_400_000))
}

/**
 * 人类可读的年龄描述。模型不擅长日期运算 —
 * 原始 ISO 时间戳不如「47 天前」能触发对陈旧度的推理。
 */
export function memoryAge(mtimeMs: number): string {
  const d = memoryAgeDays(mtimeMs)
  if (d === 0) return 'today'
  if (d === 1) return 'yesterday'
  return `${d} days ago`
}

/**
 * 超过 1 天的记忆的纯文本陈旧度提示。对新鲜（今天/昨天）记忆返回 '' —
 * 此时加警告是噪音。
 *
 * 在调用方已自行包装时使用
 *（例如 messages.ts 的 relevant_memories → wrapMessagesInSystemReminder）。
 *
 * 动机：用户反馈代码状态类记忆（file:line 引用已变更代码）仍被当作事实陈述 —
 * 引用反而让过时说法显得更可信。
 */
export function memoryFreshnessText(mtimeMs: number): string {
  const d = memoryAgeDays(mtimeMs)
  if (d <= 1) return ''
  return (
    `This memory is ${d} days old. ` +
    `Memories are point-in-time observations, not live state — ` +
    `claims about code behavior or file:line citations may be outdated. ` +
    `Verify against current code before asserting as fact.`
  )
}

/**
 * 用 <system-reminder> 标签包裹的每条记忆陈旧度说明。
 * 对 ≤1 天的记忆返回 ''。适用于调用方不自行加 system-reminder 包装的场景
 *（例如 FileReadTool 输出）。
 */
export function memoryFreshnessNote(mtimeMs: number): string {
  const text = memoryFreshnessText(mtimeMs)
  if (!text) return ''
  return `<system-reminder>${text}</system-reminder>\n`
}
