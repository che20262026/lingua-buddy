/**
 * [自定义词库 · 阶段 4] 自定义词源接入 Word Lab
 * ------------------------------------------------------------------
 * 与「离线包词源」走同一个出口：setDeckExtraWords(deckId, list) → firstShard，
 * 于是 getNextWords / lookupInDeck / buildChoices / 五步状态机 / SM-2 / S4 结算
 * 一行不改就能看到自定义词条。
 *
 * 决策 C：不扩 DeckId 联合类型。自定义词条按 lang + level 映射回现有 11 个 deckId，
 * 用 tags[1] = 'custom:<bookId>' 区分来源；initProgress 从该 tag 读出可选 source，
 * 阶段 3 的 customWordRefs 据此做删除/改词时的精确进度清理。
 *
 * 数据保护：内置硬编码词条优先，包里/自定义里同形词跳过，旧释义零覆盖。
 * 零 localStorage 键；注入替身与 offlinePackDb 同构，供冒烟隔离。
 */
import type { DeckId, WordEntry } from '../wordLabTypes'
import { builtinShard } from '../data/wordDecks'
import {
  listCustomBooks, listCustomWords,
  type CustomWord,
} from '../lib/customWordDb'

/** 与 customWordRefs.CUSTOM_SOURCE_PREFIX 严格一致 */
export const CUSTOM_SOURCE_TAG = 'custom:'

/** [可测性] 转发自定义库后端注入出口：冒烟按模块加载时 db 是独立实例，必须从本模块注入 */
export {
  setCustomWordBackend, createMemoryCustomBackend, clearCustomWords,
} from '../lib/customWordDb'

/** 等级 → 目标 deckId（与 wordSourceProvider.levelToDeckId 同语义；独立实现避免循环依赖） */
export function customLevelToDeckId(lang: 'en' | 'ru', level: string): DeckId {
  const l = String(level || '').toUpperCase()
  if (lang === 'ru') return l === 'A2' ? 'ru_a2' : 'ru_a1'
  const map: Record<string, DeckId> = {
    A1: 'junior_3500', A2: 'junior_3500', B1: 'senior_5000',
    B2: 'cet4', C1: 'cet6', C2: 'ielts_75',
  }
  return map[l] || 'senior_5000'
}

/**
 * 给 CustomWord 归属的 deckId（供单库起场用）：
 * level 命中分档则用分档，否则按语言兜底（英语 senior_5000 / 俄语 ru_a1）。
 */
export function customWordDeckId(word: CustomWord): DeckId {
  return customLevelToDeckId(word.lang, word.level)
}

/**
 * CustomWord → WordEntry；tags[0] 必须是 deckId（initProgress 据此归档），
 * tags[1] = 'custom:<bookId>'（initProgress 据此写可选 source）。
 * 俄语：word 存非重音形式保证 findWord / 拼写比对命中，wordAccented 保留重音。
 */
export function customWordToWordEntry(w: CustomWord, deckId: DeckId): WordEntry {
  const isRu = w.lang === 'ru'
  const source = `${CUSTOM_SOURCE_TAG}${w.bookId}`
  const accented = isRu ? (w.ipaOrStress || w.lemma || '') : ''
  const def = w.senses?.[0]?.def || ''
  const examples = (w.senses?.[0]?.examples || []).map((s) => String(s).split(' — ')[0])
  return {
    word: w.lemmaNormalized,
    phonetic: w.ipaOrStress ? `/${w.ipaOrStress}/` : '',
    pos: w.pos || '',
    meaningZh: def,
    meaningEn: w.senses?.[0]?.defEn || '',
    tags: [deckId, source, ...(w.tags || [])],
    cefr: (['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(String(w.level || '').toUpperCase())
      ? String(w.level).toUpperCase() : 'B1') as WordEntry['cefr'],
    examples,
    imageQuery: `simple illustration for ${w.lemma}`,
    imageAlt: `Illustration for ${w.lemma}`,
    imageUrl: '',
    collocations: [],
    language: isRu ? 'ru' : 'en',
    level: w.level || undefined,
    ...(isRu && accented ? {
      wordAccented: accented,
      pronunciationTip: `俄语重音：${accented}`,
    } : {}),
  }
}

/** 词条是否可进入词场：必须有中文释义，pending/error 的无释义词不进（避免空卡片） */
export function isLearnableCustomWord(w: CustomWord): boolean {
  return !!(w.senses?.[0]?.def || '').trim() && !!w.lemmaNormalized
}

export interface CustomWordSources {
  byDeck: Map<DeckId, WordEntry[]>
  /** 实际注入词条数（去重/保护后） */
  words: number
  /** 被跳过的同形内置词数 */
  protectedBuiltin: number
}

/**
 * 从自定义库收集可学词条并按 deckId 分组。
 * - 内置硬编码词条优先：同形词（小写）直接跳过，旧释义零覆盖；
 * - 跨库同形词（同 deck、同小写）只留第一条，幂等；
 * - 只收非空释义词条，pending/error 不污染词场。
 */
export async function collectCustomWordSources(): Promise<CustomWordSources> {
  const byDeck = new Map<DeckId, WordEntry[]>()
  const builtinCache = new Map<DeckId, Set<string>>()
  let words = 0
  let protectedBuiltin = 0
  const books = await listCustomBooks()
  for (const book of books) {
    const entries = await listCustomWords(book.id)
    for (const w of entries) {
      if (!isLearnableCustomWord(w)) continue
      const deckId = customWordDeckId(w)
      const key = w.lemmaNormalized.toLowerCase()
      let builtin = builtinCache.get(deckId)
      if (!builtin) {
        builtin = new Set(builtinShard(deckId).map((x) => x.word.toLowerCase()))
        builtinCache.set(deckId, builtin)
      }
      if (builtin.has(key)) { protectedBuiltin++; continue }
      const list = byDeck.get(deckId) || []
      if (list.some((x) => x.word === key)) continue
      list.push(customWordToWordEntry(w, deckId))
      byDeck.set(deckId, list)
      words++
    }
  }
  return { byDeck, words, protectedBuiltin }
}
