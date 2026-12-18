/**
 * [阶段 4 · 词场接入] WordSourceProvider
 * ------------------------------------------------------------------
 * 合并「内置种子 + 已下载离线包词源 + 自定义词库词源」：
 * - 把离线包 LexiconEntry / 自定义 CustomWord 映射成词场 WordEntry
 *   （tags[0]=deckId，tags[1]=pack/custom 来源标记）；
 * - 通过 setDeckExtraWords 注入 firstShard，于是 getNextWords / lookupInDeck /
 *   buildChoices 自动看到两类额外词源，五步状态机与结算函数一行不改；
 * - 默认不注入（旧行为逐字不变）；installOfflineWordSource() 在词场首页挂载时调用。
 *
 * source 标记：pack:<lang>:<level> / custom:<bookId>（写入 tags[1]）。
 * 优先级：内置 > 离线包 > 自定义；同形词（小写）只保留先到者，旧释义零覆盖。
 * 每日上限、单场 5 词、S3 隐藏词形、SM-2 全部由既有逻辑负责，本模块不碰。
 */
/**
 * [可测性] 转发库层注入出口：冒烟分别 loadModule 时，本模块 import 的 db
 * 与外部 db 是两个实例，统一从本模块注入才能作用于 collectPackWords。
 */
export {
  setOfflinePackBackend, createMemoryOfflineBackend, queryLexiconPrefix,
} from '../lib/offlinePackDb'
export {
  setCustomWordBackend, createMemoryCustomBackend, clearCustomWords,
} from './customWordSource'
export { setDeckExtraWords, clearDeckExtraWords, firstShard, builtinShard } from '../data/wordDecks'

import {
  setDeckExtraWords, clearDeckExtraWords, firstShard, builtinShard, DECK_META, DECK_IDS,
} from '../data/wordDecks'
import { listOfflinePacks, queryLexiconPrefix } from '../lib/offlinePackDb'
import { collectCustomWordSources } from './customWordSource'
import type { DeckId, WordEntry } from '../wordLabTypes'
import type { LexiconEntry } from './offlinePackTypes'

/** 等级 → 目标 deckId（英语分档、俄语 A1/A2） */
export function levelToDeckId(lang: 'en' | 'ru', level: string): DeckId {
  const l = String(level).toUpperCase()
  if (lang === 'ru') return l === 'A2' ? 'ru_a2' : 'ru_a1'
  const map: Record<string, DeckId> = {
    A1: 'junior_3500', A2: 'junior_3500', B1: 'senior_5000',
    B2: 'cet4', C1: 'cet6', C2: 'ielts_75',
  }
  return map[l] || 'senior_5000'
}

/** [OpenRussian] forms 的 54 槽位 → S2 语法卡六格；槽位缺失不写空壳 */
function casesFromForms(forms?: Record<string, string[]>): WordEntry['cases'] | undefined {
  if (!forms) return undefined
  const slot = (key: string): string => (forms[key]?.[0] ? forms[key][0] : '')
  const cases = {
    nom: slot('sg_nom'), gen: slot('sg_gen'), dat: slot('sg_dat'),
    acc: slot('sg_acc'), ins: slot('sg_inst'), pre: slot('sg_prep'),
  }
  // 只有真正取到至少一个格位才挂 cases，避免动词/形容词渲染空卡片
  return Object.values(cases).some(Boolean) ? cases : undefined
}

/** LexiconEntry → WordEntry；tags[0] 必须是 deckId（initProgress 据此归档） */
export function lexiconToWordEntry(e: LexiconEntry, deckId: DeckId): WordEntry {
  const source = `pack:${e.lang}:${e.level}`
  const isRu = e.lang === 'ru'
  // 重音写法：OpenRussian 在 ipaOrStress 保留原词重音；旧包没有则回退 lemma
  const accented = isRu ? (e.ipaOrStress || e.lemma || '') : ''
  const cases = isRu ? casesFromForms(e.forms) : undefined
  return {
    word: e.lemmaNormalized,
    phonetic: e.ipaOrStress ? `/${e.ipaOrStress}/` : '',
    pos: e.pos || '',
    meaningZh: e.senses[0]?.def || '',
    meaningEn: e.senses[0]?.defEn || '',
    // tags[0]=deckId、tags[1]=pack:lang:level 逐字不变（冻结断言锁）；
    // packid:<packId> 追加在末尾，供 initProgress 写可选 source='pack:<id>' 做精确进度统计
    tags: [deckId, source, ...(e.tags || []), ...(e.packId ? [`packid:${e.packId}`] : [])],
    cefr: (['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].includes(e.level) ? e.level : 'B1') as WordEntry['cefr'],
    examples: (e.senses[0]?.examples || []).map((s) => s.split(' — ')[0]),
    imageQuery: `simple illustration for ${e.lemma}`,
    imageAlt: `Illustration for ${e.lemma}`,
    imageUrl: '',
    collocations: e.synonyms || [],
    language: isRu ? 'ru' : 'en',
    level: e.level,
    ...(isRu && accented ? {
      wordAccented: accented,
      pronunciationTip: `俄语重音：${accented}`,
    } : {}),
    ...(cases ? { cases } : {}),
  }
}

/** 从已下载包收集词条并按 deckId 分组（导出供冒烟直测） */
export async function collectPackWords(): Promise<Map<DeckId, WordEntry[]>> {
  const byDeck = new Map<DeckId, WordEntry[]>()
  const packs = await listOfflinePacks()
  for (const meta of packs) {
    if (meta.status !== 'ready') continue
    const lang = meta.lang
    const entries = await queryLexiconPrefix('', lang, 100000)
    // 老词库专属包优先回自己的 deck（pack-cet6 → cet6），不再按 level 错投 cet4
    const legacyDeck = meta.legacyDeck as DeckId | undefined
    const deckId: DeckId = legacyDeck && DECK_META[legacyDeck]
      ? legacyDeck
      : levelToDeckId(lang, meta.level)
    // 数据保护：内置硬编码词条永远优先，包里同形词直接跳过，旧释义/例句/分级零覆盖
    const builtin = new Set(builtinShard(deckId).map((w) => w.word.toLowerCase()))
    const list = byDeck.get(deckId) || []
    for (const e of entries) {
      if (e.packId !== meta.id) continue
      const key = e.lemmaNormalized.toLowerCase()
      if (builtin.has(key)) continue
      if (list.some((w) => w.word === key)) continue
      list.push(lexiconToWordEntry(e, deckId))
    }
    byDeck.set(deckId, list)
  }
  return byDeck
}

/**
 * 安装额外词源：一次清空后同时重挂「离线包 + 自定义词库」（幂等）。
 * - 先写包词（优先级高），再合并自定义词；同 deck 同形词（小写）只保留先到者；
 * - 两类词源都被内置同形词保护（各自的 collect 已过滤）；
 * - 自定义库为空 / 无下载包时对应分支自然为 0，旧行为零变化。
 * 返回计数含 customWords，便于冒烟断言两类都注入。
 */
export async function installOfflineWordSource(): Promise<{
  decks: number; words: number; customWords: number
}> {
  clearDeckExtraWords()
  const byDeck = await collectPackWords()
  let words = 0
  for (const [deckId, list] of byDeck) {
    if (!list.length) continue
    setDeckExtraWords(deckId, list)
    words += list.length
  }

  // 自定义词库：失败静默降级（离线库不可用时词场仍能用内置 + 包词）
  let customWords = 0
  try {
    const custom = await collectCustomWordSources()
    for (const [deckId, list] of custom.byDeck) {
      const existing = byDeck.get(deckId) || []
      const seen = new Set(existing.map((w) => w.word.toLowerCase()))
      const merged = [...existing]
      for (const w of list) {
        const key = w.word.toLowerCase()
        if (seen.has(key)) continue // 包词优先，自定义同形词跳过
        seen.add(key)
        merged.push(w)
        customWords++
      }
      setDeckExtraWords(deckId, merged)
      byDeck.set(deckId, merged)
    }
  } catch { /* 自定义库不可用不影响内置/包词 */ }

  return { decks: byDeck.size, words, customWords }
}

/**
 * [Token 治理] 查词本地优先：内置种子词库也参与检索。
 * 只查已下载包会漏掉 3500+ 内置词条，导致本可离线回答的词仍打云端。
 * 纯本地、零 IO 等待，按完整词形 / 前缀匹配，跨库去重。
 */
export function searchBuiltinWords(word: string, lang: 'en' | 'ru', limit = 20): WordEntry[] {
  const q = String(word || '').normalize('NFC').trim().toLowerCase()
  if (!q) return []
  const out: WordEntry[] = []
  const seen = new Set<string>()
  for (const deckId of DECK_IDS) {
    const deckLang = String(deckId).startsWith('ru_') ? 'ru' : 'en'
    if (deckLang !== lang) continue
    for (const w of builtinShard(deckId)) {
      const lower = String(w.word || '').toLowerCase()
      if (lower !== q && !lower.startsWith(q)) continue
      if (seen.has(lower)) continue
      seen.add(lower)
      out.push(w)
      if (out.length >= limit) return out
    }
  }
  return out
}

/** 卸载（冒烟隔离用） */
export function uninstallOfflineWordSource(): void { clearDeckExtraWords() }

/** 判断某 deck 是否因离线包而不再"种子耗尽" */
export function deckHasPackWords(deckId: DeckId): boolean {
  return firstShard(deckId).length > 0
}
