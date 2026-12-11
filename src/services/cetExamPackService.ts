/**
 * [CET 历年真题] 离线包下载服务
 * ---------------------------------------------------------------
 * 与离线词库包同构：manifest → 下载 .jsonl.pkg → sha256 / rawSha256 双重校验
 * → DecompressionStream 解压 → 逐行白名单重建 → 写入独立 IndexedDB 库。
 * 绝不写 lexicon_entries，绝不引入第三方解析字段（重建对象天然过滤）。
 */
import {
  putCetExamPack, putCetExamSets, listCetExamPacks, removeCetExamPack,
  getCetExamPack, getCetAudioBlob, putCetAudioBlobs,
} from '../lib/cetExamDb'
import type {
  CetExamManifest, CetExamManifestItem, CetExamPackMeta, CetExamSet, CetExamType,
  CetExamProgress, CetExamDownloadResult, CetAudioUnit, CetAudioBlobRecord,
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

/** audioId 严格白名单：cet4_2020_09_s1 / cet6_2015_06_s3 */
const AUDIO_ID_RE = /^[a-z0-9]{4}_\d{4}_\d{2}_s\d+$/
const validAudioId = (v: unknown): string => typeof v === 'string' && AUDIO_ID_RE.test(v) ? v : ''

/**
 * 音频静态资源 URL 的唯一拼接入口。
 * 真实产物是 audio/<audioId>.m4a（mimeType audio/mp4），绝不是 .mp3；
 * 一律以 manifest 的 unit.file 为准，且文件名中的 id 必须与 unit.audioId 完全一致，
 * 从而同时挡住路径穿越与 CET4/CET6 串音。
 */
export function audioResourceUrl(unit: Pick<CetAudioUnit, 'audioId' | 'file'>): string {
  if (!validAudioId(unit?.audioId)) return ''
  const match = /^audio\/([a-z0-9_]+)\.m4a$/.exec(
    typeof unit?.file === 'string' ? unit.file : '',
  )
  if (!match || match[1] !== unit.audioId) return ''
  return `${PACK_DIR}${match[0]}`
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
      ...(validAudioId(item.audioId) ? { audioId: validAudioId(item.audioId) } : {}),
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
    ...(validAudioId(r.audioId) ? { audioId: validAudioId(r.audioId) } : {}),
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

export interface CetAudioDownloadSummary {
  downloaded: number
  skipped: number
  failed: number
  bytes: number
  message?: string
}

/** 校验单个音频单元并转成 Blob 记录；sha256 不一致直接拒绝落库 */
async function fetchAudioRecord(unit: CetAudioUnit, packId: string, signal?: AbortSignal): Promise<CetAudioBlobRecord> {
  const url = audioResourceUrl(unit)
  if (!url) throw new Error(`音频资源路径非法：${unit.audioId}`)
  const { bytes } = await fetcher()(url, { signal })
  if (typeof unit.sha256 === 'string' && unit.sha256 && await hasher()(bytes) !== unit.sha256) {
    throw new Error(`音频校验失败：${unit.audioId}`)
  }
  const mimeType = typeof unit.mimeType === 'string' && /^audio\//.test(unit.mimeType) ? unit.mimeType : 'audio/mp4'
  return {
    audioId: unit.audioId,
    blobData: new Blob([toBuffer(bytes)], { type: mimeType }),
    mimeType,
    packId,
    bytes: bytes.length,
    sha256: unit.sha256,
    updatedAt: Date.now(),
  }
}

/** 单段音频约 11MB：受限并发 2，避免无脑 Promise.all 在移动端一次驻留数百 MB */
const AUDIO_CONCURRENCY = 2

/** 批量确保音频已落库；单个失败只计数，不影响题目包 */
export async function downloadCetAudioUnits(
  units: CetAudioUnit[],
  packId: string,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number, bytes: number) => void,
): Promise<CetAudioDownloadSummary> {
  const out: CetAudioDownloadSummary = { downloaded: 0, skipped: 0, failed: 0, bytes: 0 }
  if (!Array.isArray(units) || !units.length) return out
  let done = 0
  let cursor = 0
  const worker = async () => {
    for (;;) {
      if (signal?.aborted) { const err = new Error('已暂停'); err.name = 'AbortError'; throw err }
      const index = cursor++
      if (index >= units.length) return
      const unit = units[index]
      try {
        if (await getCetAudioBlob(unit.audioId)) { out.skipped += 1; continue }
        const rec = await fetchAudioRecord(unit, packId, signal)
        if (!await putCetAudioBlobs([rec])) throw new Error('写入音频表失败')
        out.downloaded += 1
        out.bytes += rec.bytes
      } catch {
        out.failed += 1
      }
      done += 1
      onProgress?.(done, units.length, out.bytes)
    }
  }
  await Promise.all(Array.from({ length: Math.min(AUDIO_CONCURRENCY, units.length) }, () => worker()))
  out.message = out.failed
    ? `${out.failed} 段音频下载失败，可重新下载真题包补全`
    : out.downloaded ? `已下载 ${out.downloaded} 段听力音频` : '听力音频已在本地'
  return out
}

export interface CetAudioProgress {
  audioId: string
  status: 'downloading' | 'ready' | 'error'
  bytesDownloaded: number
  bytesTotal: number
}

/** 答题页按需下载入口：按 audioId 从清单定位唯一音频，已缓存则直接返回 true */
export async function ensureCetAudio(
  audioId: string,
  opts?: { signal?: AbortSignal; onProgress?: (p: CetAudioProgress) => void },
): Promise<boolean> {
  if (!validAudioId(audioId)) return false
  if (await getCetAudioBlob(audioId)) return true
  const manifest = await listManifest()
  if (!manifest) return false
  for (const pack of manifest.packages) {
    const unit = (pack.audioUnits ?? []).find((u) => u.audioId === audioId)
    if (!unit) continue
    const key = `audio:${audioId}`
    const prev = controllers.get(key)
    if (prev) prev.abort()
    const controller = new AbortController()
    controllers.set(key, controller)
    opts?.onProgress?.({ audioId, status: 'downloading', bytesDownloaded: 0, bytesTotal: Number(unit.bytes) || 0 })
    try {
      const rec = await fetchAudioRecord(unit, pack.id, opts?.signal ?? controller.signal)
      const ok = await putCetAudioBlobs([rec]) > 0
      opts?.onProgress?.({ audioId, status: ok ? 'ready' : 'error', bytesDownloaded: rec.bytes, bytesTotal: Number(unit.bytes) || rec.bytes })
      return ok
    } catch {
      opts?.onProgress?.({ audioId, status: 'error', bytesDownloaded: 0, bytesTotal: Number(unit.bytes) || 0 })
      return false
    } finally {
      controllers.delete(key)
    }
  }
  return false
}

/** 包内音频补齐：跳过已缓存段，只下缺失段；进度以「正在下载听力音频（X/Y）」上报 */
async function ensurePackAudio(
  item: CetExamManifestItem,
  packId: string,
  controller: AbortController,
  report: (status: CetExamProgress['status'], extra?: Partial<CetExamProgress>) => void,
): Promise<CetAudioDownloadSummary> {
  const units = item.audioUnits ?? []
  const pending: CetAudioUnit[] = []
  for (const unit of units) {
    if (!await getCetAudioBlob(unit.audioId)) pending.push(unit)
  }
  if (!pending.length) return { downloaded: 0, skipped: units.length, failed: 0, bytes: 0, message: '听力音频已在本地' }
  const totalBytes = pending.reduce((s, u) => s + (Number(u.bytes) || 0), 0)
  return await downloadCetAudioUnits(pending, packId, controller.signal, (done, total, bytes) => {
    report('downloading-audio', {
      audioDone: done,
      audioTotal: total,
      audioBytesDownloaded: bytes,
      audioBytesTotal: totalBytes,
      message: `正在下载听力音频（${done}/${total}）`,
    })
  })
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
    let controller: AbortController | null = null
    try {
      const manifest = await listManifest()
      if (!manifest) return { ok: false, packId, code: 'NETWORK', recordsWritten: 0, message: '真题包清单读取失败' }
      const item = manifest.packages.find((p) => p.id === packId)
      if (!item) return { ok: false, packId, code: 'NETWORK', recordsWritten: 0, message: '清单里没有这个真题包' }
      const existing = await getCetExamPack(packId)
      if (existing?.status === 'ready' && existing.sha256 === item.sha256) {
        /* 旧版本已下过文本：重新下载时静默补齐缺失音频，不再让用户手动选择文件 */
        controller = new AbortController()
        controllers.set(packId, controller)
        const audio = await ensurePackAudio(item, packId, controller, report)
        const total = item.audioUnits?.length ?? 0
        report('ready', {
          bytesTotal: item.bytes, bytesDownloaded: item.bytes,
          audioDone: total, audioTotal: total, message: audio.message,
        })
        return { ok: true, packId, code: 'OK', recordsWritten: existing.recordCount, message: audio.message }
      }
      controller = new AbortController()
      controllers.set(packId, controller)
      const res = await fetcher()(`${PACK_DIR}${item.file}`, { signal: controller.signal })
      const bytes: Uint8Array = res.bytes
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
      /* 文本 + 音频一次性静默下完；单段音频失败只提示，不回滚已写好的题目包 */
      let audioMessage = ''
      try {
        const audio = await ensurePackAudio(item, packId, controller!, report)
        audioMessage = audio.message ?? ''
      } catch (err) {
        if ((err as Error).name === 'AbortError') throw err
        audioMessage = '听力音频下载失败，可重新下载真题包补全'
      }
      await putCetExamPack({ ...item, status: 'ready', downloadedAt: Date.now(), dataVersion: manifest.generatedAt })
      const total = item.audioUnits?.length ?? 0
      report('ready', {
        recordsWritten: written, bytesDownloaded: bytes.length, bytesTotal: item.bytes,
        audioDone: total, audioTotal: total,
        message: audioMessage ? `真题已就绪 · ${audioMessage}` : '真题已就绪',
      })
      return { ok: true, packId, code: 'OK', recordsWritten: written, message: audioMessage }
    } catch (err) {
      const aborted = (err as Error)?.name === 'AbortError'
      report(aborted ? 'aborted' : 'error', { message: (err as Error).message })
      return {
        ok: false, packId, recordsWritten: 0,
        code: aborted ? 'ABORTED' : 'NETWORK',
        message: aborted ? '已暂停下载' : `下载失败：${(err as Error).message}`,
      }
    } finally {
      if (controller) controllers.delete(packId)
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
/** 测试注入：冒烟里让服务与内存真题库指向同一后端 */
export { setCetExamBackend, createMemoryCetExamBackend } from '../lib/cetExamDb'
