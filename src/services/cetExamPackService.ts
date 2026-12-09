/**
 * [CET 历年真题] 离线包下载服务
 * ---------------------------------------------------------------
 * 与离线词库包同构：manifest → 下载 .jsonl.pkg → sha256 / rawSha256 双重校验
 * → DecompressionStream 解压 → 逐行白名单重建 → 写入独立 IndexedDB 库。
 * 绝不写 lexicon_entries，绝不引入第三方解析字段（重建对象天然过滤）。
 */
import {
  putCetExamPack, putCetExamSets, listCetExamPacks, removeCetExamPack,
  getCetExamPack,
} from '../lib/cetExamDb'
import type {
  CetExamManifest, CetExamManifestItem, CetExamPackMeta, CetExamSet, CetExamType,
  CetExamProgress, CetExamDownloadResult,
} from './cetExamPackTypes'

export type {
  CetExamManifest, CetExamManifestItem, CetExamPackMeta, CetExamSet, CetExamType,
  CetExamProgress, CetExamDownloadResult,
} from './cetExamPackTypes'

const BASE = (() => {
  try { return (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || './' }
  catch { return './' }
})()
const MANIFEST_URL = `${BASE}offline-packs/cet-exams/manifest.json`
const PACK_DIR = `${BASE}offline-packs/cet-exams/`

interface FetchResult { bytes: Uint8Array; status?: number }

export interface CetExamTestHooks {
  fetcher?: (url: string, opts?: { signal?: AbortSignal }) => Promise<FetchResult>
  decompressor?: (bytes: Uint8Array) => Promise<string>
  hasher?: (bytes: Uint8Array) => Promise<string>
}

let hooks: CetExamTestHooks = {}
export function setCetExamTestHooks(next: CetExamTestHooks | null): void { hooks = next ?? {} }

const toBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

async function defaultFetcher(url: string, opts?: { signal?: AbortSignal }): Promise<FetchResult> {
  const res = await fetch(url, { signal: opts?.signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return { bytes: new Uint8Array(await res.arrayBuffer()), status: res.status }
}

async function defaultDecompressor(bytes: Uint8Array): Promise<string> {
  if (typeof DecompressionStream === 'undefined') throw new Error('DecompressionStream unavailable')
  const stream = new Blob([toBuffer(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'))
  return await new Response(stream).text()
}

async function defaultHasher(bytes: Uint8Array): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('crypto.subtle unavailable')
  const digest = await crypto.subtle.digest('SHA-256', toBuffer(bytes))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const fetcher = () => hooks.fetcher ?? defaultFetcher
const decompressor = () => hooks.decompressor ?? defaultDecompressor
const hasher = () => hooks.hasher ?? defaultHasher

/** [性能] Worker 解压 + 逐行 parse；返回原文 text 供 rawSha256 校验。钩子优先、失败回退主线程。 */
async function decodePack(bytes: Uint8Array): Promise<{ text: string; rows: unknown[] }> {
  if (!hooks.decompressor) {
    try {
      const { decodePackInWorker } = await import('../lib/packDecoderClient')
      return await decodePackInWorker(bytes, true)
    } catch { /* 回退主线程 */ }
  }
  const text = await decompressor()(bytes)
  const rows: unknown[] = []
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) rows.push(JSON.parse(line))
  }
  return { text, rows }
}

/** 防御性白名单重建：包里即使混入别的字段也不会落库 */
export function sanitizeCetExamRow(raw: unknown, packId: string, dataVersion: string): CetExamSet | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const part = r.part
  if (part !== 'reading' && part !== 'listening' && part !== 'translation') return null
  const id = typeof r.id === 'string' ? r.id : ''
  if (!id) return null
  const examType: CetExamType = r.examType === 'CET4' ? 'CET4' : 'CET6'
  const questions = Array.isArray(r.questions) ? r.questions.map((q: unknown) => {
    const item = (q && typeof q === 'object' ? q : {}) as Record<string, unknown>
    const options = Array.isArray(item.options) ? item.options.map((o: unknown) => {
      const opt = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>
      return { key: typeof opt.key === 'string' ? opt.key : '', text: typeof opt.text === 'string' ? opt.text : '' }
    }).filter((o) => /^[A-Z]$/.test(o.key) && !!o.text) : []
    const answer = typeof item.answer === 'string' && /^[A-Z]$/.test(item.answer) ? item.answer : ''
    return {
      qNo: Number(item.qNo) || 0,
      question: typeof item.question === 'string' ? item.question : '',
      options,
      answer,
      requiresAi: !answer || item.requiresAi === true,
    }
  }).filter((q) => !!q.question) : []
  const materials = Array.isArray(r.materials) ? r.materials.map((m: unknown) => {
    const item = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>
    return {
      id: typeof item.id === 'string' ? item.id : '',
      kind: typeof item.kind === 'string' ? item.kind : 'passage',
      text: typeof item.text === 'string' ? item.text : '',
    }
  }).filter((m) => !!m.text) : []
  if (!questions.length) return null
  return {
    id, examType,
    year: Number(r.year) || 0,
    month: Number(r.month) || 0,
    setNo: Number(r.setNo) || 0,
    part,
    materials,
    questions,
    audioUrl: typeof r.audioUrl === 'string' ? r.audioUrl : '',
    packId,
    dataVersion,
    importedAt: Date.now(),
  }
}

export interface CetExamPackService {
  listAvailable(): Promise<CetExamManifestItem[]>
  download(packId: string, opts?: { signal?: AbortSignal; onProgress?: (p: CetExamProgress) => void }): Promise<CetExamDownloadResult>
  pause(packId: string): void
  remove(packId: string): Promise<void>
  listDownloaded(): Promise<CetExamPackMeta[]>
}

const controllers = new Map<string, AbortController>()

export function pauseCetExamDownload(packId: string): void {
  const c = controllers.get(packId)
  if (c) { c.abort(); controllers.delete(packId) }
}

async function listManifest(): Promise<CetExamManifest | null> {
  try {
    const { bytes } = await fetcher()(MANIFEST_URL)
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as CetExamManifest
    if (parsed.kind !== 'cet-exam' || !Array.isArray(parsed.packages)) return null
    return parsed
  } catch { return null }
}

export const mockCetExamPackService: CetExamPackService = {
  async listAvailable() { return [] },
  async download(packId) {
    return { ok: false, packId, code: 'UNSUPPORTED', recordsWritten: 0, message: '演示模式：未接入真题包源' }
  },
  pause() {},
  async remove() {},
  async listDownloaded() { return [] },
}

const realService: CetExamPackService = {
  async listAvailable() {
    const m = await listManifest()
    return m?.packages ?? []
  },
  async download(packId, opts) {
    const report = (status: CetExamProgress['status'], extra: Partial<CetExamProgress> = {}) => {
      opts?.onProgress?.({ packId, status, bytesDownloaded: 0, bytesTotal: 0, recordsWritten: 0, ...extra })
    }
    report('checking')
    try {
      const manifest = await listManifest()
      if (!manifest) return { ok: false, packId, code: 'NETWORK', recordsWritten: 0, message: '真题包清单读取失败' }
      const item = manifest.packages.find((p) => p.id === packId)
      if (!item) return { ok: false, packId, code: 'NETWORK', recordsWritten: 0, message: '清单里没有这个真题包' }
      const existing = await getCetExamPack(packId)
      if (existing?.status === 'ready' && existing.sha256 === item.sha256) {
        report('ready', { bytesTotal: item.bytes, bytesDownloaded: item.bytes })
        return { ok: true, packId, code: 'OK', recordsWritten: existing.recordCount }
      }
      const controller = new AbortController()
      controllers.set(packId, controller)
      let bytes: Uint8Array
      try {
        const res = await fetcher()(`${PACK_DIR}${item.file}`, { signal: controller.signal })
        bytes = res.bytes
      } finally { controllers.delete(packId) }
      report('downloading', { bytesDownloaded: bytes.length, bytesTotal: item.bytes })
      if (await hasher()(bytes) !== item.sha256) {
        report('error', { message: '压缩包校验失败' })
        return { ok: false, packId, code: 'CHECKSUM_FAILED', recordsWritten: 0, message: '压缩包校验失败' }
      }
      report('decompressing', { bytesDownloaded: bytes.length, bytesTotal: item.bytes })
      /* [性能] 解压 + JSON.parse 移入 Worker，主线程只做白名单清洗与按批写库 */
      const decoded = await decodePack(bytes)
      report('verifying', { bytesDownloaded: bytes.length, bytesTotal: item.bytes })
      if (await hasher()(new TextEncoder().encode(decoded.text)) !== item.rawSha256) {
        report('error', { message: '原文校验失败' })
        return { ok: false, packId, code: 'CHECKSUM_FAILED', recordsWritten: 0, message: '原文校验失败' }
      }
      const rows = []
      for (const raw of decoded.rows) {
        const clean = sanitizeCetExamRow(raw, packId, manifest.generatedAt)
        if (clean) rows.push(clean)
      }
      if (!rows.length) throw new Error('包内没有可用记录')
      report('writing', { recordsWritten: rows.length, bytesDownloaded: bytes.length, bytesTotal: item.bytes })
      const written = await putCetExamSets(rows)
      if (!written) throw new Error('写入本地存储失败')
      await putCetExamPack({ ...item, status: 'ready', downloadedAt: Date.now(), dataVersion: manifest.generatedAt })
      report('ready', { recordsWritten: written, bytesDownloaded: bytes.length, bytesTotal: item.bytes })
      return { ok: true, packId, code: 'OK', recordsWritten: written }
    } catch (err) {
      const aborted = (err as Error)?.name === 'AbortError'
      report(aborted ? 'aborted' : 'error', { message: (err as Error).message })
      return {
        ok: false, packId, recordsWritten: 0,
        code: aborted ? 'ABORTED' : 'NETWORK',
        message: aborted ? '已暂停下载' : `下载失败：${(err as Error).message}`,
      }
    }
  },
  pause(packId) { pauseCetExamDownload(packId) },
  async remove(packId) { await removeCetExamPack(packId) },
  async listDownloaded() { return await listCetExamPacks() },
}

let manager: CetExamPackService = mockCetExamPackService
export function setCetExamPackService(service: CetExamPackService | null): void {
  manager = service ?? mockCetExamPackService
}

export async function listCetExamPacksAvailable(): Promise<CetExamManifestItem[]> {
  try { return await manager.listAvailable() } catch { return [] }
}
export async function downloadCetExamPack(
  packId: string,
  opts?: { signal?: AbortSignal; onProgress?: (p: CetExamProgress) => void },
): Promise<CetExamDownloadResult> {
  try { return await manager.download(packId, opts) }
  catch (err) {
    return { ok: false, packId, code: 'NETWORK', recordsWritten: 0, message: `降级模式：${(err as Error).message}` }
  }
}
export async function removeCetExamPackDownload(packId: string): Promise<void> {
  try { await manager.remove(packId) } catch { /* 删除失败不阻断 UI */ }
}
export async function listDownloadedCetExamPacks(): Promise<CetExamPackMeta[]> {
  try { return await manager.listDownloaded() } catch { return [] }
}
/** 生产默认真实服务；冒烟可用 setCetExamPackService(null) 回退 Mock */
export function configureCetExamPacks(enabled: boolean): void {
  manager = enabled ? realService : mockCetExamPackService
}
configureCetExamPacks(true)
export { realService as cetExamPackService }
