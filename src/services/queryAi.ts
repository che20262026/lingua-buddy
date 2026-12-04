/**
 * [查询 Query] 轻量 AI 文本通道 —— 复用现有 /.netlify/functions/chat
 * ------------------------------------------------------------------
 * 为什么不复用 dialogueDirector：那套绑定「对话档位 / 流式 / 记忆」，且是 FROZEN 文件。
 * 查询模块只需要「一句 system + 一段 user → 一段文本」，这里用最小 fetch 独立实现：
 *  - 超时用 aiStatus.createRequestSignal（只读复用，不改 FROZEN 文件）；
 *  - 失败一律返回结构化结果 + 本地降级文本，绝不抛异常打断 UI；
 *  - 与服务端契约一致：messages:[{role,content}]，成功取 { ok, content }。
 */

import { createRequestSignal } from './aiStatus'
import {
  clearTextAnalysisCache, getCachedAnalysis, putCachedAnalysis, textCacheKey,
} from '../lib/textAnalysisCache'

const CHAT_ENDPOINT = '/.netlify/functions/chat'
const DEFAULT_TIMEOUT_MS = 20_000

export type QueryAiResult =
  | { ok: true; content: string }
  | { ok: false; reason: 'aborted' | 'timeout' | 'rate-limited' | 'unavailable' | 'empty'; status?: number; detail?: string; fallbackText?: string }

/** 失败分支：UI 错误状态只存这一种，避免成功态误读 status/detail */
export type QueryAiFailure = Extract<QueryAiResult, { ok: false }>

export interface QueryAiInput {
  system: string
  user: string
  signal?: AbortSignal
  timeoutMs?: number
  /** 失败时的本地降级文本（由调用方按语言决定） */
  fallbackText?: string
  /** 任务类型：analysis 走旗舰 1000；memory 走轻量 200 且强制跳过缓存 */
  task?: 'analysis' | 'memory'
  /** 覆盖服务端输出上限（简单释义传 120，深度解析默认 1000） */
  maxTokens?: number
  /** 一次性内容（如验证码）显式跳过会话缓存 */
  noCache?: boolean
}

/** 清空会话内文本解析缓存（设置页或冒烟隔离用） */
export { clearTextAnalysisCache }

/**
 * 富文本/图片解析通道：imageDataUrl 以 data URL 形式塞进 user 消息的多模态 content。
 * 服务端 chat 会把 content 原样透传给模型；模型不支持图片时会返回文本拒绝，走降级。
 */
export async function askQueryAi(input: QueryAiInput, imageDataUrl?: string): Promise<QueryAiResult> {
  /** [Token 治理] 纯文本才进会话 LRU；图片解析绝不按文本命中 */
  const cacheKey = !imageDataUrl && !input.noCache
    ? await textCacheKey(input.system, input.user)
    : ''
  if (cacheKey) {
    const hit = getCachedAnalysis(cacheKey)
    if (hit !== null) return { ok: true, content: hit }
  }

  const req = createRequestSignal(input.timeoutMs ?? DEFAULT_TIMEOUT_MS, input.signal)
  try {
    const userContent = imageDataUrl
      ? [
          { type: 'text', text: input.user },
          { type: 'image_url', image_url: { url: imageDataUrl } },
        ]
      : input.user
    const res = await fetch(CHAT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        /** memory 分支服务端只收一条 user（压缩指令已内嵌在 user 正文里） */
        messages: input.task === 'memory'
          ? [{ role: 'user', content: userContent }]
          : [
            { role: 'system', content: input.system },
            { role: 'user', content: userContent },
          ],
        task: input.task,
        maxTokens: input.maxTokens,
      }),
      signal: req.signal,
    })
    let payload: Record<string, unknown> = {}
    try {
      const raw = await res.text()
      const parsed = raw ? JSON.parse(raw) : {}
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>
    } catch { /* 上游没回 JSON，按状态码兜底 */ }

    if (!res.ok) {
      const reason = res.status === 429 ? 'rate-limited' : res.status >= 500 ? 'unavailable' : 'unavailable'
      return {
        ok: false, reason, status: res.status,
        detail: typeof payload.error === 'string' ? payload.error : `HTTP ${res.status}`,
        fallbackText: input.fallbackText,
      }
    }
    if (payload.ok !== true || typeof payload.content !== 'string' || !payload.content.trim()) {
      return { ok: false, reason: 'empty', detail: typeof payload.error === 'string' ? payload.error : undefined, fallbackText: input.fallbackText }
    }
    const content = payload.content.trim()
    if (cacheKey) putCachedAnalysis(cacheKey, content)
    return { ok: true, content }
  } catch (err) {
    const name = (err as { name?: string })?.name
    if (name === 'AbortError') {
      const timedOut = !input.signal?.aborted
      return { ok: false, reason: timedOut ? 'timeout' : 'aborted', detail: timedOut ? '请求超时（20 秒）' : '请求已取消', fallbackText: input.fallbackText }
    }
    return { ok: false, reason: 'unavailable', detail: '网络未连通', fallbackText: input.fallbackText }
  } finally {
    req.dispose()
  }
}

/**
 * 音视频翻译的四级 Markdown 契约（顺序固定，缺一不可）。
 * 第一段原文由模型原样回填，前端会校验顺序并在缺失时用 ASR 文本补齐。
 */
export const MEDIA_SECTIONS = ['## 英文原文', '## 全文翻译', '## 语言点分析', '## 文化现象与特定表达解析'] as const

/** 拍照解析的四级 Markdown 契约：翻译置顶，文化现象收尾 */
export const ANALYSIS_SECTIONS = ['## 全文翻译', '## 生词表', '## 语法与长难句解析', '## 文化现象解析'] as const

/**
 * 系统提示词：音视频转写结果 → 严格四段 Markdown。
 * 文化现象段是核心：要求结合语境解释俚语、文化背景、隐喻与情感色彩。
 */
export function mediaTranslationSystemPrompt(srcLang: 'en' | 'ru', targetHint: string): string {
  const src = srcLang === 'ru' ? '俄语' : '英语'
  return `You are a bilingual translator and cultural analyst. ${targetHint} 源语言为${src}。` +
    '严格按以下四个 Markdown 二级标题的顺序输出，标题逐字一致，不要增删、不要调换顺序、不要加任何前言或结语：\n' +
    '## 英文原文\n' +
    '把用户消息里的转写文本逐字原样输出，不得改写、精简或纠错。\n' +
    '## 全文翻译\n' +
    '给出准确流畅的中文全文翻译，保留段落与专有名词，不逐词硬译。\n' +
    '## 语言点分析\n' +
    '用列表分析长难句（句子骨架 + 直译 + 意译）和生词（词 / 音标或转写 / 中文义 / 原文例句）。\n' +
    '## 文化现象与特定表达解析\n' +
    '这是最重要的一段：找出音频/视频里出现的俚语、特定文化背景、隐喻、或带特定情感色彩的 native 表达，' +
    '逐条用列表说明「表达原文 → 字面意思 → 文化或情感背景 → 当前语境下的真实用法」，' +
    '结合说话场景解释为什么这么说、什么场合能用、误用会怎样。' +
    '若文本中确实没有这类表达，明确写「本段未出现需特别说明的文化现象」，不要编造。'
}

/** 系统提示词：文本/拍照识别结果 → 严格四段 Markdown，全文翻译置顶 */
export function analysisSystemPrompt(srcLang: 'en' | 'ru'): string {
  const src = srcLang === 'ru' ? '俄语' : '英语'
  return `You are a patient ${src} teacher and cultural guide for Chinese learners. 请用中文解析下面的${src}文本。` +
    '严格按以下四个 Markdown 二级标题的顺序输出，标题逐字一致，不要增删、不要调换顺序、不要加任何前言或结语：\n' +
    '## 全文翻译\n' +
    '放在最上方，直接给出整段文本流畅完整的中文翻译，不夹杂解释。\n' +
    '## 生词表\n' +
    '保留结构化列表：词 / 音标或转写 / 中文义 / 原文例句。\n' +
    '## 语法与长难句解析\n' +
    '保留现有分析：句子骨架 + 直译 + 意译，说明关键语法点。\n' +
    '## 文化现象解析\n' +
    '这是最重要的一段：提炼这段话体现的西方文化背景、特定场景用词或隐含的交际意图，' +
    '逐条用列表说明「表达 → 文化背景 → 说话人真正想传达的意思 → 常见使用场合」。' +
    '若确实没有，明确写「本段未出现需特别说明的文化现象」，不要编造。'
}

/** 本地 Mock：结构与线上四段完全一致，失败时界面照样有完整骨架 */
export const MEDIA_FALLBACK_MARKDOWN = [
  '## 英文原文',
  '【本地降级】转写文本暂不可用，请稍后重试。',
  '',
  '## 全文翻译',
  '【本地降级】AI 解析暂不可用；上方转写原文可先复制保存。',
  '',
  '## 语言点分析',
  '- 暂不可用，请稍后重试。',
  '',
  '## 文化现象与特定表达解析',
  '- 本段为本地降级内容，未做文化现象分析。',
].join('\n')

export const ANALYSIS_FALLBACK_MARKDOWN = [
  '## 全文翻译',
  '【本地降级】AI 解析暂不可用，请先用词典查生词；原文已保留在上方输入框。',
  '',
  '## 生词表',
  '- 暂不可用，请稍后重试。',
  '',
  '## 语法与长难句解析',
  '- 暂不可用，请稍后重试。',
  '',
  '## 文化现象解析',
  '- 本段为本地降级内容，未做文化现象分析。',
].join('\n')

/**
 * 顺序守卫：模型漏掉标题时按契约补齐，保证 UI 永远看到四段。
 * 只补缺失标题，不重排已有内容——返回什么顺序就展示什么顺序。
 */
export function ensureSections(content: string, sections: readonly string[]): string {
  const text = (content || '').trim()
  if (!text) return sections.join('\n\n')
  const missing = sections.filter((h) => !text.includes(h))
  return missing.length ? `${text}\n\n${missing.join('\n\n')}` : text
}

/**
 * OCR 系统提示词：多模态大模型视觉提取，纯文本返回（不做前端 tesseract）。
 * 只提取裁剪框内的全部文字、逐行原样转写；不翻译、不描述、不加标题，
 * 便于直接填入文本框再交给 analysisSystemPrompt 做结构化解析。
 */
export function ocrSystemPrompt(srcLang: 'en' | 'ru'): string {
  const src = srcLang === 'ru' ? '俄语（西里尔字母）' : '英语'
  return `You are an OCR assistant with vision. 请提取这张图片中出现的全部${src}文字，` +
    '按从上到下、从左到右的顺序逐行原样转写，保留原有换行、重音与标点。' +
    '只输出提取到的纯文本正文：不要翻译、不要解释、不要描述图片、不要 Markdown 标题或列表符号、不要寒暄。' +
    '若图中没有任何可识别文字，只回复 EMPTY。'
}
