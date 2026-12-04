/**
 * [阶段 3 · 离线词典] 在线查词回退
 * ------------------------------------------------------------------
 * 本地离线包未命中时，复用既有 askQueryAi（/.netlify/functions/chat）查词，
 * 失败返回结构化降级文本，绝不抛异常打断 UI。组件不直接 fetch。
 */
import { askQueryAi, type QueryAiResult } from './queryAi'

export interface LookupResult {
  ok: boolean
  word: string
  meaning: string
  lang: 'en' | 'ru'
  /** 来源是本地包还是在线；UI 据此标注 */
  origin: 'online' | 'fallback'
  reason?: QueryAiResult extends { ok: false; reason: infer R } ? R : string
}

export interface LookupService {
  lookup: (word: string, lang: 'en' | 'ru', signal?: AbortSignal) => Promise<LookupResult>
}

const systemFor = (lang: 'en' | 'ru') => lang === 'ru'
  ? 'You are a Russian-Chinese dictionary. Reply with ONLY the Chinese meaning of the given Russian word, at most 20 characters, no explanation.'
  : 'You are an English-Chinese dictionary. Reply with ONLY the Chinese meaning of the given English word, at most 20 characters, no explanation.'

/** 默认在线实现 */
export const onlineLookupService: LookupService = {
  async lookup(word, lang, signal) {
    const cleaned = word.normalize('NFC').trim()
    if (!cleaned) return { ok: false, word, meaning: '', lang, origin: 'fallback', reason: 'empty' }
    const res: QueryAiResult = await askQueryAi({
      system: systemFor(lang),
      user: cleaned,
      signal,
      timeoutMs: 9000,
      /** 简单释义：轻量模型 + 120 上限即可，深度解析类才用 1000 */
      maxTokens: 120,
      fallbackText: lang === 'ru' ? '（在线查词暂不可用，显示降级）' : '（在线查词暂不可用，显示降级）',
    })
    if (res.ok) {
      const meaning = res.content.trim().split(/\r?\n/)[0].slice(0, 40)
      return { ok: !!meaning, word: cleaned, meaning, lang, origin: 'online' }
    }
    return {
      ok: false, word: cleaned, meaning: res.fallbackText || '（在线查词暂不可用，显示降级）',
      lang, origin: 'fallback', reason: res.reason,
    }
  },
}

/** Mock 实现（无 Key 默认） */
export const mockLookupService: LookupService = {
  async lookup(word, lang) {
    return { ok: false, word, meaning: '（演示模式：未接入在线查词）', lang, origin: 'fallback', reason: 'unavailable' }
  },
}

let current: LookupService = onlineLookupService
export function setLookupService(s: LookupService | null): void { current = s ?? mockLookupService }

/** 组件统一调用：失败回退 Mock 标注降级 */
export async function lookupOnline(word: string, lang: 'en' | 'ru', signal?: AbortSignal): Promise<LookupResult> {
  try { return await current.lookup(word, lang, signal) }
  catch {
    return { ...(await mockLookupService.lookup(word, lang)), origin: 'fallback' }
  }
}
