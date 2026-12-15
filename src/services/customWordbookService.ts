/**
 * [自定义词库 · 阶段 2] AI 补全服务层
 * ------------------------------------------------------------------
 * 职责：把用户录入的单词分批送 /.netlify/functions/customdict 补全中文释义与学习字段，
 *      任何失败都不让整批词库崩掉 —— 部分成功入库、失败留 pending 可重试，
 *      Mock / 降级时 UI 明确标注「演示 / 降级」，绝不冒充真实补全。
 *
 * 与其它模块一致的降级约定：
 *   - 默认 Mock：无 fetch / 纯 Vite dev / 未配置密钥时，本地演示补全（demo=true）；
 *   - 可替换：setCustomWordService() 注入替身，冒烟零外网验证；
 *   - 超时：createRequestSignal 合并超时 + 卸载取消，dispose() 清理；
 *   - 分批串行：每批 ≤20 词，一批完成后再发下一批，禁止全量并发触发 429 雪崩；
 *   - 部分成功：某批失败只把该批词条留 pending，其余批照常入库。
 *
 * 零 localStorage 键：进度只在内存回调里，不持久化。
 */

import { createRequestSignal } from './aiStatus'
import type { CustomSense, CustomWord } from '../lib/customWordDb'

export const CUSTOM_DICT_ENDPOINT = '/.netlify/functions/customdict'
/** 单批 20 词（服务端硬上限 30，这里留余量） */
export const ENRICH_BATCH_SIZE = 20
/** 后端 9s 超时 + 网络往返，留足余量 */
const ENRICH_TIMEOUT_MS = 14_000

export type EnrichMode = 'live' | 'demo' | 'degraded'

/** 补全结果：一条对一个输入词；ok=false 时调用方保持 pending */
export interface EnrichedWord {
  lemmaNormalized: string
  ok: boolean
  pos?: string
  ipaOrStress?: string
  senses?: CustomSense[]
  level?: string
  tags?: string[]
  media?: { id: string; hasIllustration: boolean }
  /** 失败原因（诊断用，不直接展示密钥） */
  detail?: string
}

export interface EnrichProgress {
  done: number
  total: number
  /** 当前批次是否来自本地演示 / 降级 */
  mode: EnrichMode
}

export interface EnrichWordsInput {
  words: Array<{ lemma: string; lemmaNormalized: string; lang: 'en' | 'ru' }>
  lang: 'en' | 'ru'
  signal?: AbortSignal
  onProgress?: (p: EnrichProgress) => void
}

export interface EnrichWordsResult {
  items: EnrichedWord[]
  mode: EnrichMode
  /** demo/degraded 时给用户看的诚实提示 */
  notice: string
  liveCount: number
  failedCount: number
}

/** 服务接口：默认 Mock 实现 + 可注入替身 */
export interface CustomWordService {
  enrichWords: (input: EnrichWordsInput) => Promise<EnrichWordsResult>
}

/* ---------------- 本地演示补全（明确标注，不冒充真实 AI） ---------------- */

/**
 * Mock 补全：保留词形、给一条「演示释义」占位，音标/重音留空。
 * 词条 status 由调用方写 'demo'，UI 显示「演示补全」Chip，用户可随时重试换真实补全。
 */
export function mockEnrichWords(input: EnrichWordsInput): EnrichWordsResult {
  const items: EnrichedWord[] = input.words.map((w) => ({
    lemmaNormalized: w.lemmaNormalized,
    ok: true,
    pos: 'n',
    ipaOrStress: '',
    senses: [{ def: `【演示补全】${w.lemma}（未连接 AI，请重试获取真实释义）`, examples: [] }],
    level: 'B1',
    tags: ['演示'],
    media: { id: 'emoji:📖', hasIllustration: false },
  }))
  input.onProgress?.({ done: items.length, total: input.words.length, mode: 'demo' })
  return {
    items,
    mode: 'demo',
    notice: '当前为本地演示补全，释义非真实 AI 生成；连接 AI 后可重试获取真实释义。',
    liveCount: 0,
    failedCount: 0,
  }
}

/** 单批失败：该批所有词保持 pending */
function failedBatch(words: Array<{ lemmaNormalized: string }>, detail: string): EnrichedWord[] {
  return words.map((w) => ({ lemmaNormalized: w.lemmaNormalized, ok: false, detail }))
}

/* ---------------- 真实服务：fetch + 超时 + 降级 ---------------- */

interface WireItem {
  lemma?: unknown
  pos?: unknown
  ipaOrStress?: unknown
  senses?: unknown
  level?: unknown
  tags?: unknown
  media?: unknown
}

/** 把服务端返回的不可信 item 清洗成前端 EnrichedWord */
function normalizeWireItem(raw: WireItem, fallbackNormalized: string): EnrichedWord {
  const senses: CustomSense[] = []
  if (Array.isArray(raw.senses)) {
    for (const s of raw.senses) {
      if (!s || typeof s !== 'object') continue
      const so = s as { def?: unknown; examples?: unknown }
      const def = typeof so.def === 'string' ? so.def.trim().slice(0, 30) : ''
      const examples = Array.isArray(so.examples)
        ? so.examples.map((e) => (typeof e === 'string' ? e.trim().slice(0, 80) : '')).filter(Boolean).slice(0, 2)
        : []
      if (def || examples.length) senses.push({ def, examples })
    }
  }
  const mediaRaw = raw.media && typeof raw.media === 'object' ? raw.media as Record<string, unknown> : null
  const mediaId = typeof mediaRaw?.id === 'string' && mediaRaw.id.startsWith('emoji:')
    ? mediaRaw.id.slice(0, 24)
    : 'emoji:📖'
  return {
    lemmaNormalized: fallbackNormalized,
    ok: true,
    pos: typeof raw.pos === 'string' ? raw.pos.trim().slice(0, 12) : 'n',
    ipaOrStress: typeof raw.ipaOrStress === 'string' ? raw.ipaOrStress.trim().slice(0, 64) : '',
    senses: senses.length ? senses : [{ def: '（待补充释义）', examples: [] }],
    level: /^(A1|A2|B1|B2|C1|C2)$/.test(String(raw.level || '')) ? String(raw.level) : 'B1',
    tags: Array.isArray(raw.tags)
      ? raw.tags.map((t) => (typeof t === 'string' ? t.trim().slice(0, 12) : '')).filter(Boolean).slice(0, 4)
      : [],
    media: { id: mediaId, hasIllustration: false },
  }
}

/** 单批请求结果（requester 层，默认走 fetch，可注入替身验证分批调度） */
interface BatchResponse {
  items: EnrichedWord[]
  mode: EnrichMode
  detail: string
}
/** 注入的单批请求器：冒烟用它观测「一批 20 词串行调用」，零外网 */
let injectedRequester: ((
  batch: Array<{ lemma: string; lemmaNormalized: string }>,
  lang: 'en' | 'ru',
  signal?: AbortSignal,
) => Promise<BatchResponse | null>) | null = null
export function setEnrichRequester(fn: typeof injectedRequester): void { injectedRequester = fn }

/** 发一批：成功返回 items，失败返回 null（由调用方留 pending） */
async function requestBatch(
  batch: Array<{ lemma: string; lemmaNormalized: string }>,
  lang: 'en' | 'ru',
  signal?: AbortSignal,
): Promise<BatchResponse | null> {
  if (injectedRequester) return injectedRequester(batch, lang, signal)
  const gate = createRequestSignal(ENRICH_TIMEOUT_MS, signal)
  try {
    const res = await fetch(CUSTOM_DICT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ lang, words: batch }),
      signal: gate.signal,
    })
    const raw = await res.text()
    let data: Record<string, unknown> = {}
    try { data = JSON.parse(raw) as Record<string, unknown> } catch { /* 非 JSON 一律视为失败 */ }
    if (!res.ok || data.ok !== true || !Array.isArray(data.items)) {
      const detail = typeof data.error === 'string'
        ? data.error
        : res.status === 429 ? '补全太频繁，请稍后再试' : `HTTP ${res.status || 0}`
      return { items: failedBatch(batch, detail), mode: 'degraded', detail }
    }
    /** 服务端按 lemma 回填，前端再按 lemmaNormalized 对齐；缺项保持 pending */
    const byNorm = new Map<string, EnrichedWord>()
    for (const row of data.items as WireItem[]) {
      const lemma = typeof row.lemma === 'string' ? row.lemma.normalize('NFC').toLowerCase().trim() : ''
      if (lemma) byNorm.set(lemma, normalizeWireItem(row, lemma))
    }
    const items = batch.map((w) => byNorm.get(w.lemmaNormalized) || {
      lemmaNormalized: w.lemmaNormalized, ok: false, detail: '该词未返回补全结果',
    })
    const liveCount = items.filter((i) => i.ok).length
    return {
      items,
      mode: liveCount === items.length ? 'live' : 'degraded',
      detail: liveCount === items.length ? '' : '部分词条未完成补全',
    }
  } catch (err) {
    const name = (err as { name?: string })?.name
    const detail = name === 'AbortError' ? '补全请求超时或已取消' : '网络未连通'
    return { items: failedBatch(batch, detail), mode: 'degraded', detail }
  } finally {
    gate.dispose()
  }
}

/** 默认真实服务：分批串行 + 部分成功 + 进度回调 + 降级标注 */
export async function liveEnrichWords(input: EnrichWordsInput): Promise<EnrichWordsResult> {
  const { words, lang, signal, onProgress } = input
  if (!words.length) {
    return { items: [], mode: 'live', notice: '', liveCount: 0, failedCount: 0 }
  }
  const allItems: EnrichedWord[] = []
  let anyDegraded = false
  let done = 0
  /** 串行：for...of + await，绝不 Promise.all(batch.map(...)) —— 那会一次打满限流桶 */
  for (let i = 0; i < words.length; i += ENRICH_BATCH_SIZE) {
    if (signal?.aborted) {
      allItems.push(...failedBatch(words.slice(i).map((w) => ({ lemmaNormalized: w.lemmaNormalized })), '补全已取消'))
      break
    }
    const batch = words.slice(i, i + ENRICH_BATCH_SIZE)
    const res = await requestBatch(batch, lang, signal)
    if (!res) {
      allItems.push(...failedBatch(batch.map((w) => ({ lemmaNormalized: w.lemmaNormalized })), '补全失败'))
    } else {
      allItems.push(...res.items)
      if (res.mode !== 'live') anyDegraded = true
    }
    done += batch.length
    onProgress?.({ done, total: words.length, mode: anyDegraded ? 'degraded' : 'live' })
  }
  const liveCount = allItems.filter((i) => i.ok).length
  const failedCount = allItems.length - liveCount
  return {
    items: allItems,
    mode: anyDegraded ? 'degraded' : 'live',
    notice: anyDegraded
      ? '部分词条未能补全，已保留待补全状态，可稍后重试；本次没有使用演示数据冒充真实释义。'
      : '',
    liveCount,
    failedCount,
  }
}

/* ---------------- 注入替身（冒烟 / 本地联调用） ---------------- */

let injected: CustomWordService | null = null
export function setCustomWordService(svc: CustomWordService | null): void { injected = svc }
export function getCustomWordService(): CustomWordService { return injected ?? defaultService }

/** 默认实现：环境无 fetch 时直接走 Mock（纯 Vite dev / jsdom 零外网） */
export const defaultService: CustomWordService = {
  enrichWords: (input) => (typeof fetch === 'function' ? liveEnrichWords(input) : Promise.resolve(mockEnrichWords(input))),
}

/** 对外唯一入口：走注入替身或默认服务；任何异常都转成 Mock，绝不抛给 UI */
export async function enrichWords(input: EnrichWordsInput): Promise<EnrichWordsResult> {
  try {
    return await getCustomWordService().enrichWords(input)
  } catch {
    return mockEnrichWords(input)
  }
}

/**
 * 把补全结果写回词条：只在 ok=true 时覆盖字段，失败保持 pending，幂等。
 * status 严格按本次补全模式标注：live → ready；demo/degraded → demo；失败 → pending。
 * 绝不把演示补全标成 ready 冒充真实 AI。
 */
export function applyEnrichment(
  word: CustomWord,
  item: EnrichedWord | undefined,
  mode: EnrichMode = 'demo',
): CustomWord {
  if (!item || !item.ok) return { ...word, status: 'pending' }
  return {
    ...word,
    pos: item.pos ?? word.pos,
    ipaOrStress: item.ipaOrStress ?? word.ipaOrStress,
    senses: item.senses ?? word.senses,
    level: item.level ?? word.level,
    tags: item.tags ?? word.tags,
    media: item.media ?? word.media,
    status: mode === 'live' ? 'ready' : 'demo',
    updatedAt: Date.now(),
  }
}

/** 对整批词条应用补全结果（按 lemmaNormalized 对齐），返回可直接 patchCustomWords 的数组 */
export function mergeEnrichment(
  words: CustomWord[],
  items: EnrichedWord[],
  mode: EnrichMode,
): CustomWord[] {
  const byNorm = new Map(items.map((i) => [i.lemmaNormalized, i]))
  return words.map((w) => applyEnrichment(w, byNorm.get(w.lemmaNormalized), mode))
}
