/**
 * [自定义词库 · 阶段 3] 复习队列引用一致性（纯函数，无副作用）
 * ------------------------------------------------------------------
 * 设计原则：
 * - wordProgress 表（lingua_word_progress）的 key = word.toLowerCase()，属于全局共享结构；
 * - WordProgress 类型在冻结文件 wordLabTypes.ts 中，**不新增字段、不碰 SM-2 排程代码**；
 * - 自定义词条进入词场时（阶段 4）按既有惯例写入可选 source='custom:<bookId>'，
 *   本模块沿用 useAppStore/learnedBySource 相同的「可选字段断言」读法，零类型改动。
 *
 * 两条铁律：
 * 1. 删除词库/词条：只清 source === 'custom:<bookId>' 的进度，绝不删内置/其他来源；
 * 2. 编辑 lemma：把进度 key 从旧词形迁到新词形，**保留 WordProgress 对象原样**（SM-2 排程不丢失），
 *    避免「词形改了但进度留在旧 key」的孤儿记录。
 *
 * 全部函数：幂等、不改入参、异常输入返回安全值；可脱离 React 单独单测。
 */
import type { WordProgress, WordProgressState } from '../wordLabTypes'

/** 自定义来源前缀，与 CustomWord.source（custom:<bookId>）严格一致 */
export const CUSTOM_SOURCE_PREFIX = 'custom:'

/** 读进度的可选 source（WordProgress 冻结类型无该字段，用可选断言读，零类型改动） */
export function progressSource(p: WordProgress): string | undefined {
  return (p as { source?: string }).source
}

/** 该进度是否属于指定自定义词库（精确匹配，内置来源一律 false） */
export function isCustomProgressOf(p: WordProgress, bookId: string): boolean {
  return progressSource(p) === `${CUSTOM_SOURCE_PREFIX}${bookId}`
}

/** 统计某自定义词库已进复习队列的词数 */
export function countCustomProgress(state: WordProgressState | null | undefined, bookId: string): number {
  if (!state || !state.words) return 0
  let n = 0
  for (const p of Object.values(state.words)) if (isCustomProgressOf(p, bookId)) n++
  return n
}

/**
 * 删除词库时清理其进度：只删 source 精确匹配的条目，其余（含内置/ china_track / 其他库）原样保留。
 * 返回新 state（不可变），重复调用结果一致（幂等）。
 */
export function pruneCustomProgress(state: WordProgressState, bookId: string): WordProgressState {
  const words: Record<string, WordProgress> = {}
  for (const [key, p] of Object.entries(state.words || {})) {
    if (isCustomProgressOf(p, bookId)) continue
    words[key] = p
  }
  return { ...state, words }
}

/**
 * 删除单个词条时清理它的进度：只删 key 精确匹配且 source 属于该词库的条目。
 * 返回新 state（不可变），key 不存在或来源不符时返回原 state（幂等）。
 */
export function deleteOneCustomProgress(
  state: WordProgressState,
  bookId: string,
  key: string,
): WordProgressState {
  if (!state || !state.words) return state
  const entry = state.words[key]
  if (!entry || !isCustomProgressOf(entry, bookId)) return state
  const words: Record<string, WordProgress> = {}
  for (const [k, p] of Object.entries(state.words)) {
    if (k === key) continue
    words[k] = p
  }
  return { ...state, words }
}

/**
 * 编辑词条 lemma 时迁移进度 key：把 oldKey 的进度搬到 newKey，WordProgress 对象原样保留（排程不丢）。
 * - 仅当 oldKey 条目属于该自定义词库时才迁移，绝不碰内置词条；
 * - oldKey === newKey 直接返回原 state（幂等）；
 * - newKey 已被占用时不覆盖，只清掉旧 key（避免把别人的进度挤掉）；
 * - 找不到 oldKey 返回原 state（幂等，删词场景下旧进度可能已被清理）。
 */
export function rekeyCustomProgress(
  state: WordProgressState,
  bookId: string,
  oldKey: string,
  newKey: string,
): WordProgressState {
  if (!state || !state.words || oldKey === newKey) return state
  const entry = state.words[oldKey]
  if (!entry || !isCustomProgressOf(entry, bookId)) return state

  const words: Record<string, WordProgress> = {}
  for (const [key, p] of Object.entries(state.words)) {
    if (key === oldKey) continue
    words[key] = p
  }
  // 目标 key 空闲才迁入；被占用则丢弃旧条目（词条已按 lemmaNormalized+lang 去重，冲突极罕见）
  if (!Object.prototype.hasOwnProperty.call(words, newKey)) {
    words[newKey] = { ...entry, word: newKey }
  }
  return { ...state, words }
}
