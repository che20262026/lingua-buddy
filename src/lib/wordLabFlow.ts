/**
 * Word Lab 会话流程辅助：S0 限流 / 起场 / 结算 / 生词入队 共用逻辑
 */

import type { PersistedData } from '../types'
import type { AppContextValue } from '../store/useAppStore'
import { firstShard, findWord, DECK_META, getDeckExtraWords, setDeckExtraWords } from '../data/wordDecks'
import { getNextWords } from '../services/wordCurator'
import {
  installOfflineWordSource, queryLexiconPrefix, lexiconToWordEntry, levelToDeckId,
} from '../services/wordSourceProvider'
import type { CustomWord, CustomWordbook } from '../lib/customWordDb'
import { listCustomWords, getCustomBook } from '../lib/customWordDb'
import {
  customWordDeckId, customWordToWordEntry, isLearnableCustomWord,
} from '../services/customWordSource'
import { advanceProgress, initProgress } from './wordScheduler'
import {
  builtinRef, setCurrentDeck, packProgressTag,
} from './currentDeck'
import { todayKey } from './storage'
import { uid } from './utils'
import type { DeckId, WordEntry, WordDailyQuota, WordError, WordSessionDraft } from '../wordLabTypes'
import { MAX_DAILY_LIMIT } from '../wordLabTypes'

/** [可测性] 词源后端注入出口：冒烟按模块加载时 service/db 是独立实例，必须从本模块注入 */
export {
  setOfflinePackBackend, createMemoryOfflineBackend, uninstallOfflineWordSource,
} from '../services/wordSourceProvider'
export {
  setCustomWordBackend, createMemoryCustomBackend, clearCustomWords,
} from '../services/customWordSource'

/** S0：今日剩余新词额度（跨天自动视为满额；负数按 0 处理） */
export function remainingQuota(quota: WordDailyQuota): number {
  if (quota.date !== todayKey()) return MAX_DAILY_LIMIT
  return Math.max(0, quota.limit - quota.newWordsLearned)
}

/** 每场新词数：单场最多 5 个，受剩余额度约束 */
export const SESSION_SIZE = 5

export function sessionSize(quota: WordDailyQuota): number {
  return Math.min(SESSION_SIZE, remainingQuota(quota))
}

/**
 * S0-S1：起一场新词会话。
 * 返回错误信息（未开始）或 null（已开始并跳转）。
 */
export async function startWordSession(
  app: Pick<AppContextValue, 'data' | 'update' | 'navigate' | 'notify'>,
  deckId: DeckId,
): Promise<void> {
  const remaining = remainingQuota(app.data.wordDailyQuota)
  if (remaining <= 0) {
    app.notify('今日新词额度已用完，明天再来；现在可以复习到期词')
    return
  }
  const size = Math.min(SESSION_SIZE, remaining)
  const words = await getNextWords(deckId, app.data.wordProgress, size)
  if (!words.length) {
    app.notify('这个词库的种子词都学过了，换个词库试试')
    return
  }
  const draft: WordSessionDraft = {
    deckId,
    startedAt: Date.now(),
    words: words.map((w) => w.word.toLowerCase()),
    index: 0,
    step: 'guess',
    records: [],
  }
  app.update((prev) => ({
    ...prev,
    deckSelection: setCurrentDeck(prev.deckSelection, builtinRef(deckId), deckId),
    wordSessionDraft: draft,
  }))
  app.navigate('wordSession')
}

/**
 * [离线包 → 词场] 起一场「已下载词库包」会话。
 * ------------------------------------------------------------------
 * 与 startWordSession 的关键差异：**只从该包的 IndexedDB 词条取词**，
 * 不再走 firstShard 里的内置种子；因此点击「开始学习」拿到的一定是包里的新词。
 * 词条仍映射为既有 WordEntry（tags[0]=deckId），五步状态机 / SM-2 / S0 额度全部复用。
 */
export async function startPackSession(
  app: Pick<AppContextValue, 'data' | 'update' | 'navigate' | 'notify'>,
  pack: {
    id: string; lang: 'en' | 'ru'; level: string; legacyDeck?: string
    title?: string; count?: number
  },
): Promise<void> {
  const remaining = remainingQuota(app.data.wordDailyQuota)
  if (remaining <= 0) {
    app.notify('今日新词额度已用完，明天再来；现在可以复习到期词')
    return
  }
  // 让本包词条进入 firstShard：WordSession 的 lookupInDeck / buildChoices 都走它
  await installOfflineWordSource()
  const entries = await queryLexiconPrefix('', pack.lang, 100000)
  const own = entries.filter((e) => e.packId === pack.id)
  const legacyDeck = pack.legacyDeck as DeckId | undefined
  const deckId: DeckId = legacyDeck && DECK_META[legacyDeck]
    ? legacyDeck
    : levelToDeckId(pack.lang, pack.level)
  const learned = new Set(Object.keys(app.data.wordProgress.words))
  const seen = new Set<string>()
  const words: WordEntry[] = []
  for (const e of own) {
    const w = lexiconToWordEntry(e, deckId)
    const key = w.word.toLowerCase()
    if (learned.has(key) || seen.has(key)) continue
    seen.add(key)
    words.push(w)
    if (words.length >= Math.min(SESSION_SIZE, remaining)) break
  }
  if (!words.length) {
    app.notify('这个词库包里的词都学过了，换个词库包试试')
    return
  }
  const draft: WordSessionDraft = {
    deckId,
    startedAt: Date.now(),
    words: words.map((w) => w.word.toLowerCase()),
    index: 0,
    step: 'guess',
    records: [],
  }
  app.update((prev) => ({
    ...prev,
    // 统一引用：展示用真实 pack.id；deckId 只作取词归档 tags[0]，不再冒充当前词库名
    deckSelection: setCurrentDeck(prev.deckSelection, {
      source: 'offline',
      bookId: pack.id,
      lang: pack.lang,
      name: pack.title || `${pack.level} 词库`,
      level: pack.level,
      wordCount: pack.count,
    }, deckId),
    wordSessionDraft: draft,
  }))
  app.navigate('wordSession')
}

/**
 * [自定义词库 · 阶段 4 → 词场] 起一场「自定义词库」会话。
 * ------------------------------------------------------------------
 * - 只从该 book 的 IndexedDB 词条取词（有释义、未学过），走与内置/包完全相同的
 *   五步状态机 / S0 额度 / SM-2 / XP 幂等，draft 结构一字不改；
 * - 自定义库可能混语言，按入选词各自的 lang/level 映射到现有 deckId（不扩 DeckId），
 *   用首词的 deckId 作为本场 deckId；
 * - 先把本场词注入 firstShard，保证 S4 结算 lookupInDeck 命中、initProgress 写入
 *   source='custom:<bookId>' → 阶段 3 精确清理可用。
 */
export async function startCustomBookSession(
  app: Pick<AppContextValue, 'data' | 'update' | 'navigate' | 'notify'>,
  book: Pick<CustomWordbook, 'id'> & Partial<Pick<CustomWordbook, 'name' | 'lang' | 'wordCount'>>,
): Promise<void> {
  const remaining = remainingQuota(app.data.wordDailyQuota)
  if (remaining <= 0) {
    app.notify('今日新词额度已用完，明天再来；现在可以复习到期词')
    return
  }
  const learned = new Set(Object.keys(app.data.wordProgress.words))
  const seen = new Set<string>()
  const picked: CustomWord[] = []
  const entries = await listCustomWords(book.id)
  for (const w of entries) {
    if (!isLearnableCustomWord(w)) continue
    const key = w.lemmaNormalized.toLowerCase()
    if (learned.has(key) || seen.has(key)) continue
    seen.add(key)
    picked.push(w)
    if (picked.length >= Math.min(SESSION_SIZE, remaining)) break
  }
  if (!picked.length) {
    app.notify('这个词库暂时没有可学的词条（先补全释义或换个词库）')
    return
  }
  // 装词源（包 + 全部自定义词），保证 lookupInDeck / buildChoices 都能看到
  await installOfflineWordSource()
  // 把本场词按各自 deckId 映射并注入（去重、避免覆盖内置）
  for (const w of picked) {
    const deckId = customWordDeckId(w)
    const entry = customWordToWordEntry(w, deckId)
    const extra = getDeckExtraWords(deckId)
    if (!extra.some((x) => x.word === entry.word)) setDeckExtraWords(deckId, [...extra, entry])
  }
  const deckId = customWordDeckId(picked[0])
  const draft: WordSessionDraft = {
    deckId,
    startedAt: Date.now(),
    words: picked.map((w) => w.lemmaNormalized.toLowerCase()),
    index: 0,
    step: 'guess',
    records: [],
  }
  // 元数据缺失时从 IndexedDB 补（冒烟/直调只传 id 也能拿到真实书名）
  let meta = book
  if (!meta.name || !meta.lang || meta.wordCount == null) {
    try {
      const stored = await getCustomBook(book.id)
      if (stored) meta = { ...stored, ...book }
    } catch { /* 降级：用调用方传入的最小信息 */ }
  }
  const customLang = meta.lang === 'ru' ? 'ru' : 'en'
  app.update((prev) => ({
    ...prev,
    deckSelection: setCurrentDeck(prev.deckSelection, {
      source: 'custom',
      bookId: book.id,
      lang: customLang,
      name: meta.name || '自定义词库',
      level: '',
      wordCount: meta.wordCount,
    }, deckId),
    wordSessionDraft: draft,
  }))
  app.navigate('wordSession')
}

/**
 * [复习接词场] 起一场「复习」会话：词源来自复习队列 / 到期词，
 * 与 startWordSession 的关键差异：不检查 S0 新词额度、不扣新词额度。
 * 单场最多 5 词仍保留（SESSION_SIZE），wordIds 由调用方从复习队列挑好传入。
 * 已存在的未完成复习草稿直接续用（中途退出再进不重复结算）。
 */
export function startReviewSession(
  app: Pick<AppContextValue, 'data' | 'update' | 'navigate' | 'notify'>,
  wordIds: string[],
  returnTo: 'review' = 'review',
): void {
  const words = wordIds.map((w) => w.toLowerCase().trim()).filter(Boolean)
  if (!words.length) {
    app.notify('复习队列里还没有可用单词，先去词场学几个词吧')
    return
  }
  const existing = app.data.wordSessionDraft
  if (existing?.mode === 'review'
    && existing.words.join('|') === words.slice(0, SESSION_SIZE).join('|')) {
    // 中途退出后续学：沿用原草稿（含已完成的 records），不重新起场、不重复结算
    app.navigate('wordSession', { mode: 'review', wordIds: existing.words, returnTo })
    return
  }
  const sized = words.slice(0, SESSION_SIZE)
  const progress = app.data.wordProgress.words
  const firstEntry = findWord(sized[0])
  const deckId = (firstEntry?.tags[0] as DeckId) || progress[sized[0]]?.deckId || 'senior_5000'
  const draft: WordSessionDraft = {
    deckId,
    startedAt: Date.now(),
    words: sized,
    index: 0,
    step: 'guess',
    records: [],
    mode: 'review',
    returnTo,
  }
  app.update((prev) => ({ ...prev, wordSessionDraft: draft }))
  app.navigate('wordSession', { mode: 'review', wordIds: sized, returnTo })
}

/** S2 的 4 选 1 选项：1 个正确释义 + 3 个同库干扰项（确定性伪随机，便于测试） */
export function buildChoices(entry: WordEntry, deckId: DeckId): string[] {
  const pool = firstShard(deckId).filter((w) => w.word !== entry.word)
  const start = entry.word.length % Math.max(1, pool.length)
  const distractors: string[] = []
  for (let i = 0; i < pool.length && distractors.length < 3; i++) {
    const cand = pool[(start + i * 3) % pool.length]
    if (cand && cand.meaningZh !== entry.meaningZh && !distractors.includes(cand.meaningZh)) {
      distractors.push(cand.meaningZh)
    }
  }
  const all = [entry.meaningZh, ...distractors]
  // 确定性洗牌
  const shift = entry.word.length % all.length
  return [...all.slice(shift), ...all.slice(0, shift)]
}

/** S3 打字模式：逐字母比对。cells 里只放用户自己输入的字母，不回显答案 */
export interface SpellingCell { ch: string; ok: boolean }

/**
 * [俄语 й/и 修复] 输入法/点击拼凑的统一归一化：
 * - NFC：把「и + 组合短音符 U+0306」合成预组合 й，消除组合字符导致的假性错误；
 * - toLowerCase：输入法误开大写时统一小写；
 * - trim：过滤首尾空格。
 * 英语词条用的是纯 ASCII，三步对它们都是恒等操作，行为零变化。
 */
export function normalizeSpelling(s: string): string {
  return s.normalize('NFC').toLowerCase().trim()
}

export function compareSpelling(target: string, input: string): {
  correct: boolean
  cells: SpellingCell[]
} {
  const t = normalizeSpelling(target)
  const i = normalizeSpelling(input)
  const cells: SpellingCell[] = []
  const len = Math.max(t.length, i.length)
  for (let k = 0; k < len; k++) {
    cells.push({ ch: k < i.length ? i[k] : '·', ok: t[k] === i[k] })
  }
  return { correct: t === i, cells }
}

/**
 * [俄语 й/и 易混淆提示] 仅当「归一化后标准答案与用户输入长度一致、
 * 且每一处差异都是 и(U+0438) ↔ й(U+0439) 互换」时才返回提示，否则 null。
 * 严格限定条件，避免把真正拼错多个字母的情况误导成「只是短音符错了」。
 */
export interface ConfusableHint {
  /** 用户实际输入的字母 */
  from: string
  /** 标准答案里正确的字母 */
  to: string
  /** 首个差异位的下标（0 起） */
  index: number
}
export function yiConfusion(target: string, input: string): ConfusableHint | null {
  const t = normalizeSpelling(target)
  const i = normalizeSpelling(input)
  if (t === i || t.length !== i.length) return null
  let hint: ConfusableHint | null = null
  for (let k = 0; k < t.length; k++) {
    if (t[k] === i[k]) continue
    const pair = `${t[k]}${i[k]}`
    if (pair !== 'йи' && pair !== 'ий') return null // 存在非 и/й 差异 → 不提示
    if (!hint) hint = { from: i[k], to: t[k], index: k }
  }
  return hint
}

/**
 * 书写阶段遮蔽目标词：把提示文本里出现的该词（大小写不敏感，含常见屈折形式）替换成 ____。
 *
 * S3 与易错本重拼都要求用户「凭记忆写出来」，因此中文释义、英释、例句、搭配、
 * 图片 alt 等一切可能带词形的文本都要先过这一层，避免答案就摆在输入框旁边。
 */
export function maskTargetWord(text: string, word: string): string {
  const stem = word.toLowerCase().trim()
  if (!stem || !text) return text
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const forms = new Set<string>([stem, `${stem}s`, `${stem}es`, `${stem}ed`, `${stem}ing`, `${stem}d`])
  if (stem.endsWith('y')) forms.add(`${stem.slice(0, -1)}ies`)
  if (stem.endsWith('e')) {
    forms.add(`${stem.slice(0, -1)}ing`)
    forms.add(`${stem.slice(0, -1)}ed`)
  }
  const pattern = [...forms].sort((a, b) => b.length - a.length).map(escape).join('|')
  return text.replace(new RegExp(`\\b(?:${pattern})\\b`, 'gi'), '____')
}

/** S4 结算：写入进度 / 限流 / 易错本；返回 XP 增量 */
export function finishWordSession(
  prev: PersistedData,
  draft: WordSessionDraft,
  errorsToAdd: Array<{ word: string; type: 'guess' | 'spelling'; detail: string }>,
): { next: PersistedData; xp: number } {
  const now = Date.now()
  const today = todayKey()
  const entries = new Map<string, WordEntry>()
  for (const w of draft.words) {
    const hit = lookupInDeck(w, draft.deckId)
    if (hit) entries.set(w, hit)
  }

  const wordsMap = { ...prev.wordProgress.words }
  for (const w of draft.words) {
    const entry = entries.get(w)
    if (entry && !wordsMap[w]) wordsMap[w] = initProgress(entry, 'wordlab', now)
  }

  const quota = prev.wordDailyQuota.date === today
    ? prev.wordDailyQuota
    : { date: today, newWordsLearned: 0, limit: prev.wordDailyQuota.limit }
  const learnedCount = draft.words.filter((w) => wordsMap[w] && prev.wordProgress.words[w] == null).length

  const newErrors: WordError[] = errorsToAdd.map((e) => ({
    id: uid('werr'),
    word: e.word.toLowerCase(),
    deckId: draft.deckId,
    type: e.type,
    detail: e.detail.slice(0, 60),
    createdAt: now,
    resolveCount: 0,
    resolved: false,
  }))
  // 同词同类型的未解决错误只保留最新一条；不同类型（猜错/拼错）各自留档
  const mergedErrors = [...newErrors, ...prev.wordErrors]
    .filter((e, idx, arr) => e.resolved
      || arr.findIndex((x) => x.word === e.word && x.type === e.type && !x.resolved) === idx)

  const xp = draft.words.length * 10

  return {
    next: {
      ...prev,
      wordProgress: { ...prev.wordProgress, words: wordsMap, version: 1 },
      wordDailyQuota: {
        ...quota,
        newWordsLearned: quota.newWordsLearned + learnedCount,
      },
      wordErrors: mergedErrors,
      wordSessionDraft: null,
    },
    xp,
  }
}

/**
 * [复习接词场] 复习场结算：走统一 SM-2 / 艾宾浩斯阶梯（advanceProgress），
 * 但**不碰 wordDailyQuota.newWordsLearned**（复习不消耗新词额度，连续 20 词不触发上限）。
 * 每个词保留原 source / origin / deckId；只补已作答词（records 里有记录的），
 * 中途退出的未完成词不误判、不重复结算。
 */
export function settleReviewSession(
  prev: PersistedData,
  draft: WordSessionDraft,
  errorsToAdd: Array<{ word: string; type: 'guess' | 'spelling'; detail: string }>,
): { next: PersistedData; settledWords: string[] } {
  const now = Date.now()
  const wordsMap = { ...prev.wordProgress.words }
  const settledWords: string[] = []

  for (const rec of draft.records) {
    if (!rec || !rec.word) continue
    const key = rec.word.toLowerCase()
    const p = wordsMap[key]
    if (!p) continue // 只复习已入队词；不在队列里的词不新建，绝不产生新词
    const correct = rec.guessCorrect !== false && rec.spellingPassed
    wordsMap[key] = advanceProgress(p, correct, now)
    settledWords.push(key)
  }

  const newErrors: WordError[] = errorsToAdd.map((e) => ({
    id: uid('werr'),
    word: e.word.toLowerCase(),
    deckId: draft.deckId,
    type: e.type,
    detail: e.detail.slice(0, 60),
    createdAt: now,
    resolveCount: 0,
    resolved: false,
  }))
  const mergedErrors = [...newErrors, ...prev.wordErrors]
    .filter((e, idx, arr) => e.resolved
      || arr.findIndex((x) => x.word === e.word && x.type === e.type && !x.resolved) === idx)

  return {
    next: {
      ...prev,
      wordProgress: { ...prev.wordProgress, words: wordsMap, version: 1 },
      // 关键：wordDailyQuota 原样透传，一个字节都不改
      wordErrors: mergedErrors,
      wordSessionDraft: null,
    },
    settledWords,
  }
}

function lookupInDeck(word: string, deckId: DeckId): WordEntry | undefined {
  return firstShard(deckId).find((w) => w.word.toLowerCase() === word)
}

/**
 * 阅读 / 观后生词一键加入词场队列：
 * 只入队（status new / dueAt now → 进入阶梯第 0 级等待首复），不计当日新词上限。
 */
export function enqueueWordFromContext(
  app: Pick<AppContextValue, 'data' | 'update' | 'notify'>,
  word: string,
  origin: 'reading' | 'video',
  meaningZh: string,
): void {
  const key = word.toLowerCase().trim()
  if (!key) return
  if (app.data.wordProgress.words[key]) {
    app.notify(`「${word}」已在词场队列中`)
    return
  }
  app.update((prev) => {
    // 轻量入队：不构造完整词条，直接初始化阶梯第 0 级
    const now = Date.now()
    return {
      ...prev,
      wordProgress: {
        ...prev.wordProgress,
        words: {
          ...prev.wordProgress.words,
          [key]: {
            word: key,
            deckId: prev.deckSelection.activeDeckId ?? 'senior_5000',
            origin,
            status: 'ladder',
            ladderStep: 0,
            sm2Level: -1,
            dueAt: now + 10 * 60 * 1000,
            firstLearnedAt: now,
            reviewCount: 0,
            errorCount: 0,
            correctStreak: 0,
          },
        },
      },
    }
  })
  app.notify(`已把「${word}」加入词场复习队列`)
}
