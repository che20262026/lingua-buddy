/**
 * [Token 治理] 上下文窗口与输出上限的单一真源
 * ------------------------------------------------------------------
 * 前后端共用：前端滑动窗口、服务端 max_tokens 分档、研讨长文按提问切片。
 * 全部为纯函数，冒烟可直接喂数据断言，不依赖 DOM / 网络 / localStorage。
 * 不新增任何存储键，也不触碰 FROZEN 文件。
 */

/** 只发最近 4 轮 = 8 条 message（system 由服务端单独拼，不占窗口） */
export const CONTEXT_WINDOW_TURNS = 4
export const CONTEXT_WINDOW_MESSAGES = CONTEXT_WINDOW_TURNS * 2

/** 单条历史正文上限：大肥鱼从 800 收紧到 500，场景对话由 FROZEN 层维持原状 */
export const CONTEXT_MESSAGE_CHARS = 500

/**
 * 对话类输出上限。原先 500 会截断结构化 JSON（reply + translation + feedback
 * + hints + state + stageSummary），实测授权微调到 700，保证长解析不被截断。
 */
export const CHAT_MAX_TOKENS = 700
/** 解析类（四段 Markdown / 结构化分析）上限 */
export const ANALYSIS_MAX_TOKENS = 1000
/** 闲聊单轮 / 会话总结 / 口语评测：输出短且是紧凑 JSON */
export const CASUAL_MAX_TOKENS = 300
export const SUMMARY_MAX_TOKENS = 300
export const JUDGE_MAX_TOKENS = 300
/** 记忆压缩：≤100 字摘要，200 tokens 足够且不会截断 */
export const MEMORY_MAX_TOKENS = 200

/** 服务端兜底钳制：调用方传了异常值也不许越过 2000 */
export const MAX_OUTPUT_TOKEN_CEILING = 2000

/** 滑动窗口：先由调用方过滤空消息，再截取最后 limit 条 */
export function slidingWindow<T>(messages: T[], limit = CONTEXT_WINDOW_MESSAGES): T[] {
  if (!Array.isArray(messages) || limit <= 0) return []
  return messages.slice(-limit)
}

/** 把可选 maxTokens 钳制到 [1, ceiling]，非法值回落 fallback */
export function clampMaxTokens(raw: unknown, fallback: number, ceiling = MAX_OUTPUT_TOKEN_CEILING): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n) || n < 1) return fallback
  return Math.min(ceiling, Math.floor(n))
}

/**
 * 研讨长文切片：只给与当前提问相关的段落 + 前后各一段。
 * 命中不到关键词时保守给开头两段，绝不把整章塞进每一轮 payload。
 */
export function selectRelevantExcerpt(
  chapterText: string,
  userInput: string,
  maxChars = 1400,
): string {
  const paras = String(chapterText || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!paras.length) return ''

  const query = String(userInput || '').toLowerCase()
  const terms = query.match(/[\p{L}\p{N}]{2,}/gu) || []
  let hit = -1
  let best = 0
  for (let i = 0; i < paras.length; i++) {
    const lower = paras[i].toLowerCase()
    let score = 0
    for (const term of terms) if (lower.includes(term)) score++
    if (score > best) { best = score; hit = i }
  }

  const from = hit < 0 ? 0 : Math.max(0, hit - 1)
  const to = hit < 0 ? Math.min(paras.length, 2) : Math.min(paras.length, hit + 2)
  const picked = paras.slice(from, to)

  const parts: string[] = []
  let used = 0
  for (const para of picked) {
    const extra = parts.length ? para.length + 2 : para.length
    if (used + extra > maxChars) break
    parts.push(para)
    used += extra
  }
  return parts.join('\n\n').slice(0, maxChars)
}
