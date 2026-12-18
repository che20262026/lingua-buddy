/**
 * [当前词库·统一引用] 三类词库（内置 / 在线扩展包 / 自定义）共用同一份"带来源的引用"
 * ------------------------------------------------------------------
 * 问题背景：此前 deckSelection 只有 activeDeckId（DeckId 枚举），在线包被
 * levelToDeckId() 写成同等级内置 id，自定义库只写 customBookId，首页只读
 * activeDeckId → 永远显示内置库名。本模块是唯一的读写解析入口：
 *
 * - CurrentDeckRef：source + bookId + lang + name + level（+ 展示附加信息）
 * - setCurrentDeck()：写入时原子清掉另外两类字段，三 Tab 不串库；
 *   activeDeckId 仅保留为「取词归档 deckId」（WordEntry.tags[0] 需要），
 *   展示层禁止再读它查 DECK_META。
 * - resolveCurrentDeck()：同步解析；只有旧数据（无 current）才回退到
 *   customBookId / activeDeckId，保证旧存档零破坏。
 * - isCurrentDeck()：三 Tab 高亮唯一判据，兼容旧数据。
 * - countPackProgress()：包词条 tags 末尾 packid:<id> → initProgress 写可选
 *   source='pack:<id>'，按 packId 精确统计（不同于 tags[1] 的 pack:lang:level）。
 * - warnOnce()：引用失效诊断日志按 key 去重，不刷屏。
 *
 * 本模块不改任何 localStorage 键：current 挂在既有 lingua_deck_selection 内，
 * storage.loadData() 的浅合并让旧数据天然得到 current=undefined。
 */
import { DECK_IDS, DECK_META } from '../data/wordDecks'
import type { DeckId, DeckSelectionState } from '../wordLabTypes'
import type { WordProgressState } from '../wordLabTypes'
import type { CustomLang } from './customWordDb'

export type CurrentDeckSource = 'builtin' | 'offline' | 'custom'

/** 统一当前词库引用；wordCount / emblem / subtitle 只用于展示，缺省安全降级 */
export interface CurrentDeckRef {
  source: CurrentDeckSource
  /** builtin=DeckId；offline=pack.id；custom=book.id */
  bookId: string
  lang: 'en' | 'ru'
  name: string
  level: string
  wordCount?: number
  emblem?: string
  subtitle?: string
}

/** 引用失效时回退的内置库（只作为安全兜底，不改默认值） */
export const FALLBACK_DECK_ID: DeckId = 'senior_5000'

const warned = new Set<string>()

/** 一次性诊断日志：同一 key 只提示一次，避免每次渲染刷屏 */
export function warnCurrentDeck(key: string, message: string): void {
  if (warned.has(key)) return
  warned.add(key)
  // eslint-disable-next-line no-console
  console.warn(`[currentDeck] ${message}`)
}

/** 仅供测试复位诊断去重状态 */
export function resetCurrentDeckWarnings(): void {
  warned.clear()
}

function normalizeLang(lang: CustomLang | string | undefined): 'en' | 'ru' {
  return lang === 'ru' ? 'ru' : 'en'
}

/** 由内置 DeckId 构造引用（name/level 来自 DECK_META，永不查映射） */
export function builtinRef(id: DeckId): CurrentDeckRef {
  const meta = DECK_META[id]
  return {
    source: 'builtin',
    bookId: id,
    lang: id.startsWith('ru_') ? 'ru' : 'en',
    name: meta?.name ?? id,
    level: meta?.cefr ?? '',
    wordCount: meta?.shardSize,
    emblem: meta?.emblem,
    subtitle: meta?.subtitle,
  }
}

/**
 * 统一写入：写入 current 并原子清掉另外两类来源的专属字段。
 * archiveDeckId 只供取词/归档使用（tags[0]），展示层不读 activeDeckId。
 */
export function setCurrentDeck(
  prev: DeckSelectionState,
  ref: CurrentDeckRef,
  archiveDeckId: DeckId | null = null,
): DeckSelectionState {
  return {
    activeDeckId: ref.source === 'builtin' ? (ref.bookId as DeckId) : archiveDeckId,
    customBookId: ref.source === 'custom' ? ref.bookId : undefined,
    current: ref,
    pickedAt: Date.now(),
  }
}

/** 同步解析唯一入口：优先 current；仅旧数据（无 current）走 legacy 回退 */
export function resolveCurrentDeck(sel: DeckSelectionState | null | undefined): CurrentDeckRef | null {
  if (!sel) return null
  const cur = sel.current
  if (cur && typeof cur.bookId === 'string' && typeof cur.source === 'string'
    && ['builtin', 'offline', 'custom'].includes(cur.source)) {
    return {
      source: cur.source,
      bookId: cur.bookId,
      lang: normalizeLang(cur.lang),
      name: cur.name || cur.bookId,
      level: cur.level || '',
      ...(cur.wordCount != null ? { wordCount: cur.wordCount } : {}),
      ...(cur.emblem ? { emblem: cur.emblem } : {}),
      ...(cur.subtitle ? { subtitle: cur.subtitle } : {}),
    }
  }
  // 旧数据兼容（零破坏）：只认内置的 activeDeckId 与自定义的 customBookId
  if (sel.customBookId) {
    return {
      source: 'custom', bookId: sel.customBookId, lang: 'en',
      name: '自定义词库', level: '',
    }
  }
  if (sel.activeDeckId && DECK_IDS.includes(sel.activeDeckId)) {
    return builtinRef(sel.activeDeckId)
  }
  return null
}

/** 三个 Tab 的统一高亮判据：兼容旧数据，按来源严格隔离 */
export function isCurrentDeck(
  sel: DeckSelectionState | null | undefined,
  source: CurrentDeckSource,
  id: string,
): boolean {
  const ref = resolveCurrentDeck(sel)
  if (ref) return ref.source === source && ref.bookId === id
  // current 缺失且 legacy 也没有 → 未选；custom 旧数据只认 customBookId
  return source === 'builtin' && sel?.activeDeckId === id
}

/** 引用失效后的安全回退：给一次可诊断日志，落到有效内置库 */
export function fallbackDeckSelection(sel: DeckSelectionState, reason: string): {
  next: DeckSelectionState
  ref: CurrentDeckRef
} {
  const legacyId = sel.activeDeckId && DECK_IDS.includes(sel.activeDeckId)
    ? sel.activeDeckId
    : FALLBACK_DECK_ID
  warnCurrentDeck(`fallback:${sel.current?.bookId ?? legacyId}`, reason)
  const ref = builtinRef(legacyId)
  return { next: setCurrentDeck(sel, ref, legacyId), ref }
}

/** pack 精确进度标记：仅追加在 tags 末尾，不碰 tags[1]=pack:lang:level */
export function packProgressTag(packId: string): string {
  return `packid:${packId}`
}

/** 词条 tags 是否带本包精确标记 */
export function hasPackProgressTag(tags: string[] | undefined, packId: string): boolean {
  return !!tags?.includes(packProgressTag(packId))
}

export function isPackProgress(p: unknown, packId: string): boolean {
  return (p as { source?: string })?.source === `pack:${packId}`
}

/** 按 packId 统计已学词条（与 custom 的 source='custom:<id>' 同构，互不干扰） */
export function countPackProgress(state: WordProgressState | null | undefined, packId: string): number {
  if (!state || !state.words) return 0
  let n = 0
  for (const p of Object.values(state.words)) if (isPackProgress(p, packId)) n++
  return n
}
