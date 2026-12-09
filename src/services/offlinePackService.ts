/**
 * [阶段 2 · 离线词库包] 下载与存储管理器（唯一入口）
 * ------------------------------------------------------------------
 * 流程：storage.estimate → fetch manifest → 分片下载（断点续传）→
 *       gzip 流式解压 → 逐行 JSON.parse → 每批 500 写 IndexedDB →
 *       SHA-256 校验（失败自动重下一次）。
 *
 * 契约：默认 Mock + setOfflinePackService 可替换 + 远程失败回退；
 *       组件不直接 fetch；不新增 localStorage 键；不进 PWA precache。
 *
 * 可测性：jsdom 无 DecompressionStream / crypto.subtle / Worker，
 *       用 setOfflinePackTestHooks 注入替身，生产路径零改动。
 */
import {
  putPack,   getPack, listOfflinePacks, deletePackMeta,
  putLexiconEntries, deletePackEntries, putPackChunk, getPackChunk, deletePackChunks,
  getLexiconEntry, queryLexiconPrefix,
} from '../lib/offlinePackDb'
import type {
  PackManifest, PackManifestItem, OfflinePackMeta, LexiconEntry, PackProgress,
  DownloadPackResult, OfflinePackService,
} from './offlinePackTypes'
import { BUILTIN_ATTRIBUTION, type AttributionDoc } from '../data/offlinePackAttribution'

export type { PackManifest, PackManifestItem, OfflinePackMeta, LexiconEntry, PackProgress, DownloadPackResult } from './offlinePackTypes'

/**
 * [可测性] 转发库层注入与查询出口。
 * 原因：冒烟用 esbuild 分别 loadModule 时，service 内部 import 的 db 与 smoke 单独加载的 db
 * 是两个模块实例，直接对外部 db 注入替身不会作用于 service。统一从 service 转发即可共享同一实例。
 */
export {
  setOfflinePackBackend, getOfflinePackBackend, createMemoryOfflineBackend,
  getPack, listOfflinePacks, listOfflinePacks as listDownloaded, getLexiconEntry, queryLexiconPrefix, putPack, putLexiconEntries,

  putPackChunk, getPackChunk, clearOfflinePacks,
} from '../lib/offlinePackDb'

/** manifest 位置：public/offline-packs/manifest.json，与 BASE_URL 相对
 *  注意：esbuild 冒烟加载时 import.meta.env 为 undefined，必须可选链兜底 */
const BASE = (() => {
  try { return (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || './' }
  catch { return './' }
})()
const MANIFEST_URL = 'offline-packs/manifest.json'
/** [OpenRussian] 独立词库清单；合并进返回对象，绝不写回主 manifest（17 条被冒烟冻结） */
const RU_MANIFEST_URL = 'offline-packs/ru/manifest.json'
const PACK_DIR = 'offline-packs/'
const BATCH_SIZE = 500
const DEFAULT_CHUNK_SIZE = 64 * 1024

/* ---------------- 可观测计数（模块级，冒烟/诊断读取） ---------------- */

export interface OfflineTelemetry {
  downloads: number
  cacheHits: number
  resumedChunks: number
  checksumRetries: number
  writes: number
  aborts: number
  errors: number
}
const telemetry: OfflineTelemetry = {
  downloads: 0, cacheHits: 0, resumedChunks: 0, checksumRetries: 0,
  writes: 0, aborts: 0, errors: 0,
}
export function getOfflineTelemetry(): OfflineTelemetry { return { ...telemetry } }
export function resetOfflineTelemetry(): void {
  telemetry.downloads = 0; telemetry.cacheHits = 0; telemetry.resumedChunks = 0
  telemetry.checksumRetries = 0; telemetry.writes = 0; telemetry.aborts = 0; telemetry.errors = 0
}

/* ---------------- 测试钩子（生产默认走真实实现） ---------------- */

export interface FetchResult { bytes: Uint8Array; status?: number }
export interface OfflinePackTestHooks {
  /** 默认：fetch(url, { headers:{Range} }) → arrayBuffer */
  fetcher?: (url: string, opts?: { range?: [number, number]; signal?: AbortSignal }) => Promise<FetchResult>
  /** 默认：DecompressionStream('gzip') 流式解压为文本 */
  decompressor?: (bytes: Uint8Array) => Promise<string>
  /** 默认：crypto.subtle.digest('SHA-256')；不可用时回退简单哈希（仅测试） */
  hasher?: (bytes: Uint8Array) => Promise<string>
  /** 默认：逐行 JSON.parse（可在 Worker 中执行） */
  parser?: (text: string, packId: string) => Promise<LexiconEntry[]>
  /** 默认：navigator.storage.estimate()；不可用视为空间充足 */
  estimate?: () => Promise<{ usage: number; quota: number }>
}
let testHooks: OfflinePackTestHooks = {}
export function setOfflinePackTestHooks(hooks: OfflinePackTestHooks | null): void {
  testHooks = hooks ?? {}
}

const bytesToArrayBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

async function defaultFetcher(url: string, opts?: { range?: [number, number]; signal?: AbortSignal }): Promise<FetchResult> {
  const headers: Record<string, string> = opts?.range
    ? { Range: `bytes=${opts.range[0]}-${opts.range[1]}` }
    : {}
  const res = await fetch(url, { headers, signal: opts?.signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { bytes: new Uint8Array(await res.arrayBuffer()), status: res.status }
}

async function defaultDecompressor(bytes: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable')
  const ds = new DecompressionStream('gzip')
  const stream = new Blob([bytesToArrayBuffer(bytes)]).stream().pipeThrough(ds)
  return await new Response(stream).text()
}

async function defaultHasher(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytesToArrayBuffer(bytes))
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  throw new Error('crypto.subtle unavailable')
}

async function defaultParser(text: string, packId: string): Promise<LexiconEntry[]> {
  const out: LexiconEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const e = JSON.parse(line)
    out.push({ ...e, packId })
  }
  return out
}

async function defaultEstimate(): Promise<{ usage: number; quota: number }> {
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    const e = await navigator.storage.estimate()
    return { usage: e.usage || 0, quota: e.quota || 0 }
  }
  return { usage: 0, quota: 0 }
}

const fetcher = () => testHooks.fetcher ?? defaultFetcher
const decompressor = () => testHooks.decompressor ?? defaultDecompressor
const hasher = () => testHooks.hasher ?? defaultHasher
const parser = () => testHooks.parser ?? defaultParser
const estimate = () => testHooks.estimate ?? defaultEstimate

/**
 * [性能] 解压 + 逐行 JSON.parse 优先在 Worker 完成；Worker 不可用（jsdom / 老浏览器）
 * 或解码失败时回退主线程原路径。测试钩子（decompressor / parser）始终最高优先级，
 * 冒烟替身契约零改动。
 */
export async function decodeEntries(bytes: Uint8Array, gzip: boolean, packId: string): Promise<LexiconEntry[]> {
  if (!testHooks.decompressor && !testHooks.parser) {
    try {
      const { decodePackInWorker } = await import('../lib/packDecoderClient')
      const { rows } = await decodePackInWorker(bytes, gzip)
      return rows.map((r) => ({ ...(r as LexiconEntry), packId }))
    } catch { /* 回退下方主线程路径 */ }
  }
  const text = gzip ? await decompressor()(bytes) : new TextDecoder().decode(bytes)
  return parser()(text, packId)
}

/* ---------------- 取消/暂停：模块级 controller 表 ---------------- */

const controllers = new Map<string, AbortController>()
export function abortPack(packId: string): void {
  const c = controllers.get(packId)
  if (c) { c.abort(); controllers.delete(packId) }
}

/* ---------------- Mock 实现（无网络时可用） ---------------- */

export const mockOfflinePackService: OfflinePackService = {
  async listAvailable() { return [] },
  async download(packId) {
    return { ok: false, packId, code: 'UNSUPPORTED', entriesWritten: 0, message: '演示模式：未接入离线包源' }
  },
  pause() {},
  async remove() {},
  async listDownloaded() { return [] },
}

/* ---------------- 真实实现 ---------------- */

let manager: OfflinePackService = mockOfflinePackService

export function setOfflinePackService(service: OfflinePackService | null): void {
  manager = service ?? mockOfflinePackService
}
export function getOfflinePackService(): OfflinePackService { return manager }

/* ---------------- 离线词典检索（本地优先 + 俄语变形还原） ---------------- */

/** 俄语变形还原：words 形态到 lemma 的常见后缀映射（词形→查询候选） */
export function russianFormCandidates(word: string): string[] {
  const w = word.normalize('NFC').toLowerCase().trim()
  if (!w) return []
  const out = new Set([w])
  // 常见屈折后缀：去掉后尝试命中原形（保守，不尝试所有组合）
  const suffixes = ['ами', 'ями', 'ах', 'ях', 'ов', 'ев', 'ий', 'ая', 'ое', 'ые', 'ого', 'ему', 'ых', 'им', 'ах', 'ей', 'ой', 'ем', 'ом', 'у', 'ю', 'а', 'я', 'е', 'и', 'ы']
  for (const s of suffixes) {
    if (w.length > s.length + 2 && w.endsWith(s)) out.add(w.slice(0, -s.length))
  }
  return [...out]
}

/** 词典检索命中：精确 → 前缀 → 俄语变形还原；全程走 IndexedDB 索引，O(limit) */
export async function searchLexicon(query: string, lang: 'en' | 'ru', limit = 20): Promise<LexiconEntry[]> {
  const q = query.normalize('NFC').toLowerCase().trim()
  if (!q) return []
  const exact = await getLexiconEntry(q, lang)
  if (exact) return [exact]
  const prefix = await queryLexiconPrefix(q, lang, limit)
  if (prefix.length) return prefix
  if (lang === 'ru') {
    for (const cand of russianFormCandidates(q)) {
      if (cand === q) continue
      const hit = await getLexiconEntry(cand, lang)
      if (hit) return [hit]
      const more = await queryLexiconPrefix(cand, lang, limit)
      if (more.length) return more
    }
  }
  return []
}

/** 动态读取 attribution.json（远程失败回退内置常量，保证 CC 署名永远可见） */
export async function loadAttribution(): Promise<AttributionDoc> {
  try {
    const { bytes } = await fetcher()(`${BASE}offline-packs/attribution.json`)
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as AttributionDoc
    if (Array.isArray(parsed.sources) && parsed.sources.length) return parsed
    return BUILTIN_ATTRIBUTION
  } catch {
    return BUILTIN_ATTRIBUTION
  }
}

/** 组件统一调用入口：当前服务失败自动回退 Mock（标注降级） */
export async function listPackCatalog(): Promise<PackManifestItem[]> {
  try { return await manager.listAvailable() }
  catch { return await mockOfflinePackService.listAvailable() }
}

/** 下载入口：组件只调这里，不直接 fetch */
export async function downloadOfflinePack(
  packId: string,
  opts?: { signal?: AbortSignal; onProgress?: (p: PackProgress) => void; chunkSize?: number },
): Promise<DownloadPackResult> {
  try { return await manager.download(packId, opts) }
  catch (err) {
    const r = await mockOfflinePackService.download(packId)
    return { ...r, message: `演示/降级模式：${(err as Error).message}` }
  }
}

export async function removeOfflinePack(packId: string): Promise<void> {
  try { await manager.remove(packId) } catch { /* 离线兜底：删除失败不阻断 UI */ }
}

/* ---------------- 真实下载核心（导出供冒烟直测） ---------------- */

/** 拉取 manifest（带 1 次内存缓存，刷新后重新拉） */
let manifestCache: PackManifest | null = null
export async function fetchManifest(): Promise<PackManifest> {
  const { bytes } = await fetcher()(`${BASE}${MANIFEST_URL}`)
  const text = new TextDecoder().decode(bytes)
  const parsed = JSON.parse(text) as PackManifest
  if (!Array.isArray(parsed.packages)) throw new Error('manifest 格式错误')
  // 独立清单只读合并：新词源不写进主 manifest，避免破坏 17 条冻结断言与去重统计。
  // 独立清单拉取失败（未生成 / 网络问题）时静默跳过，主词库链路不受影响。
  try {
    const ru = await fetcher()(`${BASE}${RU_MANIFEST_URL}`)
    const ruManifest = JSON.parse(new TextDecoder().decode(ru.bytes)) as PackManifest
    if (Array.isArray(ruManifest.packages)) {
      const ids = new Set(parsed.packages.map((p) => p.id))
      for (const item of ruManifest.packages) {
        if (item.lang === 'ru' && !ids.has(item.id)) parsed.packages.push(item)
      }
    }
  } catch { /* 独立清单不存在时保持旧行为 */ }
  manifestCache = parsed
  return parsed
}

/** 拼接包 URL：与 manifest 的 file 字段对应 */
export function packUrl(item: PackManifestItem): string {
  return `${BASE}${PACK_DIR}${item.file}`
}

/** 分片下载（含断点续传）：返回整包压缩字节 */
export async function downloadPackBytes(
  item: PackManifestItem,
  opts: { signal?: AbortSignal; onProgress?: (p: PackProgress) => void; chunkSize?: number } = {},
): Promise<{ bytes: Uint8Array; resumed: number }> {
  const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE
  const total = item.bytes
  const chunks = Math.ceil(total / chunkSize)
  const parts = new Uint8Array(total)
  let resumed = 0

  for (let i = 0; i < chunks; i++) {
    if (opts.signal?.aborted) throw new Error('ABORTED')
    const start = i * chunkSize
    const end = Math.min(total, start + chunkSize) - 1
    const done = await getPackChunk(item.id, i)
    if (done?.verified && done.data) {
      // 断点续传：已校验片从本地记录恢复字节，不再发网络请求
      const cached = Uint8Array.from(atob(done.data), (c) => c.charCodeAt(0))
      if (cached.length === end - start + 1) {
        parts.set(cached, start)
        telemetry.resumedChunks += 1
        resumed += 1
        opts.onProgress?.({
          packId: item.id, status: 'downloading', chunksDone: i + 1, chunksTotal: chunks,
          bytesDownloaded: Math.min(total, end + 1), bytesTotal: total, message: '续传',
        })
        continue
      }
    }
    const { bytes } = await fetcher()(packUrl(item), { range: [start, end], signal: opts.signal })
    const piece = bytes.subarray(0, end - start + 1)
    parts.set(piece, start)
    // 片字节落库（base64），供中断后续传跳过；单片 ≤64KB，base64 膨胀可控
    let encoded = ''
    if (typeof btoa === 'function') {
      encoded = btoa(String.fromCharCode(...piece))
    }
    await putPackChunk({
      key: `${item.id}:${i}`, packId: item.id, index: i,
      start, end, bytes: piece.length, verified: true, at: Date.now(), data: encoded,
    })
    opts.onProgress?.({
      packId: item.id, status: 'downloading', chunksDone: i + 1, chunksTotal: chunks,
      bytesDownloaded: Math.min(total, start + bytes.length), bytesTotal: total,
    })
  }
  return { bytes: parts, resumed }
}

/** gzip 魔数：服务器若声明 Content-Encoding:gzip，fetch 拿到的是已解压的 JSONL 明文 */
const isGzipBytes = (b: Uint8Array): boolean => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b

/** 校验失败重下一次；仍失败返回 CHECKSUM_FAILED。expectedHash 为空表示旧 manifest 无原文哈希，跳过校验 */
export async function verifyOrRedownload(
  item: PackManifestItem,
  bytes: Uint8Array,
  signal?: AbortSignal,
  expectedHash: string | undefined = item.sha256,
): Promise<{ ok: boolean; bytes: Uint8Array; retried: boolean }> {
  if (!expectedHash) return { ok: true, bytes, retried: false }
  const hash = await hasher()(bytes)
  if (hash === expectedHash) return { ok: true, bytes, retried: false }
  // 第一次校验失败：完整重下一次（不自动第三次）
  telemetry.checksumRetries += 1
  const again = await fetcher()(packUrl(item), { signal })
  const hash2 = await hasher()(again.bytes)
  return { ok: hash2 === expectedHash, bytes: again.bytes, retried: true }
}

/** 批量写词条：每批 500 条，避免在 UI 线程产生长事务 */
export async function writeEntries(entries: LexiconEntry[], packId: string): Promise<number> {
  let written = 0
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    const batch = entries.slice(i, i + BATCH_SIZE).map((e) => ({ ...e, packId }))
    const ok = await putLexiconEntries(batch)
    if (!ok) break
    written += batch.length
  }
  telemetry.writes += written
  return written
}

/** 删除包：元数据 + 词条 + 分片记录一起清 */
export async function removePackCascade(packId: string): Promise<void> {
  await deletePackMeta(packId)
  await deletePackEntries(packId)
  await deletePackChunks(packId)
}

/** 整包 SHA 通过后，把所有片标为 verified（供后续断点续传跳过） */
export async function markChunksVerified(packId: string, total: number, chunkSize = DEFAULT_CHUNK_SIZE): Promise<void> {
  for (let i = 0; i < total; i++) {
    const rec = await getPackChunk(packId, i)
    if (rec) await putPackChunk({ ...rec, verified: true })
    void chunkSize
  }
}

/** 真实 service 主体 */
const realService: OfflinePackService = {
  async listAvailable() {
    try { return (await fetchManifest()).packages }
    catch {
      // 远程失败回退：已下载包的元数据
      const local = await listOfflinePacks()
      return local.map((m) => ({
        id: m.id, lang: m.lang, level: m.level, count: m.count, file: m.file,
        bytes: m.bytes, rawBytes: m.rawBytes, sha256: m.sha256,
      }))
    }
  },

  async download(packId, opts) {
    telemetry.downloads += 1
    const signal = opts?.signal
    const controller = new AbortController()
    const relay = () => controller.abort()
    signal?.addEventListener('abort', relay, { once: true })
    controllers.set(packId, controller)

    const report = (status: PackProgress['status'], extra: Partial<PackProgress> = {}) =>
      opts?.onProgress?.({ packId, status, chunksDone: 0, chunksTotal: 0, bytesDownloaded: 0, bytesTotal: 0, ...extra })

    try {
      report('checking')
      // 已有完整包 → 直接命中，不发网络
      const existing = await getPack(packId)
      if (existing?.status === 'ready') {
        telemetry.cacheHits += 1
        report('ready', { message: '已下载，直接使用本机缓存' })
        return { ok: true, packId, code: 'OK', entriesWritten: existing.count, message: 'cache hit' }
      }

      // 空间预检（不可用则视为充足）
      const manifest = manifestCache || await fetchManifest()
      const item = manifest.packages.find((p) => p.id === packId)
      if (!item) return { ok: false, packId, code: 'UNSUPPORTED', entriesWritten: 0, message: '包不存在于 manifest' }
      const space = await estimate()()
      if (space.quota > 0 && space.quota - space.usage < item.bytes * 2) {
        return { ok: false, packId, code: 'NO_SPACE', entriesWritten: 0, message: '本机空间不足' }
      }

      report('downloading')
      const { bytes, resumed } = await downloadPackBytes(item, { ...opts, signal: controller.signal })
      void resumed

      if (controller.signal.aborted) {
        telemetry.aborts += 1
        return { ok: false, packId, code: 'ABORTED', entriesWritten: 0, message: '已取消' }
      }

      // 兼容两种部署：① 正常返回 gzip 字节；② 服务器自动解压后返回明文 JSONL
      const gzipped = isGzipBytes(bytes)

      report('verifying')
      const verified = await verifyOrRedownload(
        item, bytes, controller.signal, gzipped ? item.sha256 : item.rawSha256,
      )
      if (!verified.ok) {
        await putPack({
          id: packId, lang: item.lang, level: item.level, count: item.count, file: item.file,
          bytes: item.bytes, rawBytes: item.rawBytes, sha256: item.sha256, status: 'error',
          chunksDone: 0, chunksTotal: 1, downloadedAt: Date.now(), dataVersion: manifest.generatedAt,
          ...(item.legacyDeck ? { legacyDeck: item.legacyDeck } : {}),
          error: 'SHA-256 校验失败（已重试一次）',
        })
        return { ok: false, packId, code: 'CHECKSUM_FAILED', entriesWritten: 0, message: '校验失败，请稍后重试' }
      }

      report('decompressing')
      /* [性能] 解压 + JSON.parse 在 Worker 完成，主线程只收结构化行数组再按批写库 */
      const entries = await decodeEntries(bytes, gzipped, packId)
      report('writing')
      const written = await writeEntries(entries, packId)
      await putPack({
        id: packId, lang: item.lang, level: item.level, count: written, file: item.file,
        bytes: item.bytes, rawBytes: item.rawBytes, sha256: item.sha256, status: 'ready',
        chunksDone: 0, chunksTotal: 0, downloadedAt: Date.now(), dataVersion: manifest.generatedAt,
        ...(item.legacyDeck ? { legacyDeck: item.legacyDeck } : {}),
      })
      await deletePackChunks(packId)
      report('ready', { bytesDownloaded: item.bytes, bytesTotal: item.bytes })
      return { ok: true, packId, code: 'OK', entriesWritten: written }
    } catch (err) {
      const aborted = controller.signal.aborted || (err as Error).message === 'ABORTED'
      if (aborted) {
        telemetry.aborts += 1
        await putPack({
          id: packId, lang: 'en', level: '', count: 0, file: '', bytes: 0, rawBytes: 0, sha256: '',
          status: 'paused', chunksDone: 0, chunksTotal: 0, downloadedAt: Date.now(), dataVersion: '',
        }).catch(() => {})
        return { ok: false, packId, code: 'ABORTED', entriesWritten: 0, message: '已暂停，下次可续传' }
      }
      telemetry.errors += 1
      return { ok: false, packId, code: 'NETWORK', entriesWritten: 0, message: (err as Error).message }
    } finally {
      signal?.removeEventListener('abort', relay)
      controllers.delete(packId)
    }
  },

  pause(packId) { abortPack(packId) },
  async remove(packId) { await removePackCascade(packId) },
  async listDownloaded() { return listOfflinePacks() },
}

/** 生产环境默认切真实 service；冒烟可用 setOfflinePackService(null) 回退 Mock */
export function configureOfflinePacks(enabled: boolean): void {
  setOfflinePackService(enabled ? realService : null)
}
configureOfflinePacks(true)

export { realService as offlinePackService }
