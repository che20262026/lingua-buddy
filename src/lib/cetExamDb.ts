/**
 * [CET 历年真题] 独立 IndexedDB 库
 * ---------------------------------------------------------------
 * 为什么独立：主库 db.ts v1、lingua_offline_store v1、词典库、视觉库都被
 * smoke 冻结，升版本加表会破坏既有基线。真题包与背单词词库毫无关系，
 * 尤其不能写进 lexicon_entries。这里零 localStorage 键，生命周期自管。
 *
 * 四张表：
 * - cet_exam_sets     一套卷一个 part 的记录（题干 / 选项 / 字母 / 原文材料 / audioId）
 * - cet_exam_packs    已下载包元数据与校验值
 * - cet_exam_progress 逐题作答记录（含我们服务端生成的解析缓存）
 * - cet_audio_blobs   听力音频 Blob（v2 新增，按 audioId 一一对应，零 localStorage 键）
 *
 * 约定（沿用 db.ts / offlinePackDb.ts 的成熟模式）：
 * - 所有方法都不抛异常，失败返回安全默认值；
 * - 提供内存替身与注入替身，jsdom 冒烟可直接驱动；
 * - 清空入口给 resetAll / 删除包调用。
 */
import type {
  CetExamSet, CetExamPackMeta, CetExamProgressRecord, CetExamType, CetAudioBlobRecord,
} from '../services/cetExamPackTypes'

export const CET_EXAM_DB_NAME = 'lingua_cet_exam_store'
/** v2 新增 cet_audio_blobs（听力音频二进制），旧三表结构与语义不变 */
export const CET_EXAM_DB_VERSION = 2
export const STORE_CET_SETS = 'cet_exam_sets'
export const STORE_CET_PACKS = 'cet_exam_packs'
export const STORE_CET_PROGRESS = 'cet_exam_progress'
export const STORE_CET_AUDIO = 'cet_audio_blobs'
export const IDX_CET_AUDIO_PACK = 'byPack'
export const IDX_CET_EXAM_YEAR = 'byExamYear'
export const IDX_CET_PACK = 'byPack'
export const IDX_CET_PART = 'byPart'
export const IDX_CET_SET = 'bySet'

export interface CetExamBackend {
  putSets: (sets: CetExamSet[]) => Promise<number>
  getSet: (id: string) => Promise<CetExamSet | null>
  listSets: () => Promise<CetExamSet[]>
  listSetsByExam: (examType: CetExamType, year?: number) => Promise<CetExamSet[]>
  deleteSetsByPack: (packId: string) => Promise<number>
  putPack: (meta: CetExamPackMeta) => Promise<boolean>
  getPack: (id: string) => Promise<CetExamPackMeta | null>
  listPacks: () => Promise<CetExamPackMeta[]>
  deletePack: (id: string) => Promise<void>
  putProgress: (rec: CetExamProgressRecord) => Promise<boolean>
  listProgressBySet: (setId: string) => Promise<CetExamProgressRecord[]>
  deleteProgressByPack: (packId: string, setIds: string[]) => Promise<number>
  putAudioBlobs: (list: CetAudioBlobRecord[]) => Promise<number>
  getAudioBlob: (audioId: string) => Promise<CetAudioBlobRecord | null>
  deleteAudioByPack: (packId: string) => Promise<number>
  clear: () => Promise<void>
}

/* ---------------- 内存替身（隐私模式 / jsdom 冒烟） ---------------- */

export function createMemoryCetExamBackend(): CetExamBackend {
  const sets = new Map<string, CetExamSet>()
  const packs = new Map<string, CetExamPackMeta>()
  const progress = new Map<string, CetExamProgressRecord>()
  const audio = new Map<string, CetAudioBlobRecord>()
  return {
    async putSets(list) {
      let n = 0
      for (const s of list) { if (s?.id) { sets.set(s.id, s); n += 1 } }
      return n
    },
    async getSet(id) { return sets.get(id) ?? null },
    async listSets() { return [...sets.values()] },
    async listSetsByExam(examType, year) {
      return [...sets.values()].filter((s) => s.examType === examType && (year === undefined || s.year === year))
    },
    async deleteSetsByPack(packId) {
      let n = 0
      for (const [id, s] of sets) if (s.packId === packId) { sets.delete(id); n += 1 }
      return n
    },
    async putPack(m) { if (!m?.id) return false; packs.set(m.id, m); return true },
    async getPack(id) { return packs.get(id) ?? null },
    async listPacks() { return [...packs.values()] },
    async deletePack(id) { packs.delete(id) },
    async putProgress(r) { if (!r?.id) return false; progress.set(r.id, r); return true },
    async listProgressBySet(setId) { return [...progress.values()].filter((r) => r.setId === setId) },
    async deleteProgressByPack(packId, setIds) {
      const ids = new Set(setIds)
      let n = 0
      for (const [id, r] of progress) if (ids.has(r.setId)) { progress.delete(id); n += 1 }
      return n
    },
    async putAudioBlobs(list) {
      let n = 0
      for (const item of list) { if (item?.audioId) { audio.set(item.audioId, item); n += 1 } }
      return n
    },
    async getAudioBlob(audioId) { return audio.get(audioId) ?? null },
    async deleteAudioByPack(packId) {
      let n = 0
      for (const [id, r] of audio) if (r.packId === packId) { audio.delete(id); n += 1 }
      return n
    },
    async clear() { sets.clear(); packs.clear(); progress.clear(); audio.clear() },
  }
}

/* ---------------- 注入替身 ---------------- */

let injected: CetExamBackend | null = null
export function setCetExamBackend(backend: CetExamBackend | null): void { injected = backend }
export function getCetExamBackend(): CetExamBackend | null { return injected }
export function isPersistentCetExamBackend(): boolean {
  return injected === null && typeof indexedDB !== 'undefined' && !!indexedDB
}

/* ---------------- 原生 IndexedDB 实现 ---------------- */

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB) { reject(new Error('IndexedDB unavailable')); return }
    let req: IDBOpenDBRequest
    try { req = indexedDB.open(CET_EXAM_DB_NAME, CET_EXAM_DB_VERSION) }
    catch (err) { reject(err); return }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_CET_SETS)) {
        const s = db.createObjectStore(STORE_CET_SETS, { keyPath: 'id' })
        s.createIndex(IDX_CET_EXAM_YEAR, ['examType', 'year'], { unique: false })
        s.createIndex(IDX_CET_PACK, 'packId', { unique: false })
        s.createIndex(IDX_CET_PART, 'part', { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE_CET_PACKS)) {
        db.createObjectStore(STORE_CET_PACKS, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(STORE_CET_PROGRESS)) {
        const p = db.createObjectStore(STORE_CET_PROGRESS, { keyPath: 'id' })
        p.createIndex(IDX_CET_SET, 'setId', { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE_CET_AUDIO)) {
        const a = db.createObjectStore(STORE_CET_AUDIO, { keyPath: 'audioId' })
        a.createIndex(IDX_CET_AUDIO_PACK, 'packId', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
    req.onblocked = () => reject(new Error('IndexedDB blocked'))
  })
}

function read<T>(store: string, run: (s: IDBObjectStore) => IDBRequest<T>, fallback: T): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve) => {
    try {
      const tx = db.transaction(store, 'readonly')
      const req = run(tx.objectStore(store))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(fallback)
      tx.oncomplete = () => db.close()
      tx.onerror = () => db.close()
      tx.onabort = () => db.close()
    } catch { db.close(); resolve(fallback) }
  }))
}

function write(store: string, run: (s: IDBObjectStore) => void): Promise<boolean> {
  return openDb().then((db) => new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(store, 'readwrite')
      run(tx.objectStore(store))
      tx.oncomplete = () => { db.close(); resolve(true) }
      tx.onerror = () => { db.close(); resolve(false) }
      tx.onabort = () => { db.close(); resolve(false) }
    } catch { db.close(); resolve(false) }
  }))
}

const nativeBackend: CetExamBackend = {
  async putSets(list) {
    const ok = await write(STORE_CET_SETS, (s) => { for (const item of list) if (item?.id) s.put(item) })
    return ok ? list.length : 0
  },
  async getSet(id) {
    return read(STORE_CET_SETS, (s) => s.get(id) as IDBRequest<CetExamSet | undefined>, undefined)
      .then((v) => v ?? null)
  },
  async listSets() {
    return read(STORE_CET_SETS, (s) => s.getAll() as IDBRequest<CetExamSet[]>, [])
  },
  async listSetsByExam(examType, year) {
    return read(STORE_CET_SETS, (s) => (
      year === undefined
        ? s.index(IDX_CET_EXAM_YEAR).getAll(IDBKeyRange.only(examType))
        : s.index(IDX_CET_EXAM_YEAR).getAll(IDBKeyRange.only([examType, year]))
    ) as IDBRequest<CetExamSet[]>, [])
  },
  async deleteSetsByPack(packId) {
    const ids = await read(STORE_CET_SETS, (s) => s.index(IDX_CET_PACK).getAllKeys(packId) as IDBRequest<IDBValidKey[]>, [])
    const ok = await write(STORE_CET_SETS, (s) => { for (const id of ids) s.delete(id) })
    return ok ? ids.length : 0
  },
  async putPack(m) {
    if (!m?.id) return false
    return write(STORE_CET_PACKS, (s) => { s.put(m) })
  },
  async getPack(id) {
    return read(STORE_CET_PACKS, (s) => s.get(id) as IDBRequest<CetExamPackMeta | undefined>, undefined)
      .then((v) => v ?? null)
  },
  async listPacks() {
    return read(STORE_CET_PACKS, (s) => s.getAll() as IDBRequest<CetExamPackMeta[]>, [])
  },
  async deletePack(id) { await write(STORE_CET_PACKS, (s) => { s.delete(id) }) },
  async putProgress(r) {
    if (!r?.id) return false
    return write(STORE_CET_PROGRESS, (s) => { s.put(r) })
  },
  async listProgressBySet(setId) {
    return read(STORE_CET_PROGRESS, (s) => s.index(IDX_CET_SET).getAll(setId) as IDBRequest<CetExamProgressRecord[]>, [])
  },
  async deleteProgressByPack(_packId, setIds) {
    const ids = new Set(setIds)
    const all = await read(STORE_CET_PROGRESS, (s) => s.getAll() as IDBRequest<CetExamProgressRecord[]>, [])
    const targets = all.filter((r) => ids.has(r.setId))
    const ok = await write(STORE_CET_PROGRESS, (s) => { for (const r of targets) s.delete(r.id) })
    return ok ? targets.length : 0
  },
  async putAudioBlobs(list) {
    let n = 0
    for (let i = 0; i < list.length; i += 20) {
      const batch = list.slice(i, i + 20)
      const ok = await write(STORE_CET_AUDIO, (s) => { for (const item of batch) s.put(item) })
      if (ok) n += batch.length
    }
    return n
  },
  async getAudioBlob(audioId) {
    return await read(STORE_CET_AUDIO, (s) => s.get(audioId) as IDBRequest<CetAudioBlobRecord | undefined>, undefined)
      .then((r) => r ?? null)
  },
  async deleteAudioByPack(packId) {
    const ids = await read(STORE_CET_AUDIO, (s) => s.index(IDX_CET_AUDIO_PACK).getAllKeys(packId) as IDBRequest<IDBValidKey[]>, [])
      .catch(() => [] as IDBValidKey[])
    const ok = await write(STORE_CET_AUDIO, (s) => { for (const id of ids) s.delete(id) })
    return ok ? ids.length : 0
  },
  async clear() {
    for (const store of [STORE_CET_SETS, STORE_CET_PACKS, STORE_CET_PROGRESS, STORE_CET_AUDIO]) {
      await write(store, (s) => { s.clear() })
    }
  },
}

const memoryBackend = createMemoryCetExamBackend()
const getBackend = (): CetExamBackend => injected ?? (isPersistentCetExamBackend() ? nativeBackend : memoryBackend)

/* ---------------- 对外方法（全部不抛错） ---------------- */

export async function putCetExamSets(sets: CetExamSet[]): Promise<number> {
  try { return await getBackend().putSets(sets) } catch { return 0 }
}
export async function getCetExamSet(id: string): Promise<CetExamSet | null> {
  try { return await getBackend().getSet(id) } catch { return null }
}
export async function listCetExamSets(): Promise<CetExamSet[]> {
  try { return await getBackend().listSets() } catch { return [] }
}
export async function listCetExamSetsByExam(examType: CetExamType, year?: number): Promise<CetExamSet[]> {
  try { return await getBackend().listSetsByExam(examType, year) } catch { return [] }
}
export async function deleteCetExamSetsByPack(packId: string): Promise<number> {
  try { return await getBackend().deleteSetsByPack(packId) } catch { return 0 }
}
export async function putCetExamPack(meta: CetExamPackMeta): Promise<boolean> {
  try { return await getBackend().putPack(meta) } catch { return false }
}
export async function getCetExamPack(id: string): Promise<CetExamPackMeta | null> {
  try { return await getBackend().getPack(id) } catch { return null }
}
export async function listCetExamPacks(): Promise<CetExamPackMeta[]> {
  try { return await getBackend().listPacks() } catch { return [] }
}
export async function deleteCetExamPack(id: string): Promise<void> {
  try { await getBackend().deletePack(id) } catch { /* 删除失败不阻断 UI */ }
}
export async function putCetExamProgress(rec: CetExamProgressRecord): Promise<boolean> {
  try { return await getBackend().putProgress(rec) } catch { return false }
}
export async function listCetExamProgressBySet(setId: string): Promise<CetExamProgressRecord[]> {
  try { return await getBackend().listProgressBySet(setId) } catch { return [] }
}
export async function putCetAudioBlobs(list: CetAudioBlobRecord[]): Promise<number> {
  try { return await getBackend().putAudioBlobs(list) } catch { return 0 }
}
export async function getCetAudioBlob(audioId: string): Promise<CetAudioBlobRecord | null> {
  try { return await getBackend().getAudioBlob(audioId) } catch { return null }
}
export async function deleteCetAudioByPack(packId: string): Promise<number> {
  try { return await getBackend().deleteAudioByPack(packId) } catch { return 0 }
}
export async function removeCetExamPack(packId: string): Promise<void> {
  const sets = await listCetExamSets().catch(() => [])
  const owned = sets.filter((s) => s.packId === packId).map((s) => s.id)
  await getBackend().deleteProgressByPack(packId, owned).catch(() => 0)
  await getBackend().deleteSetsByPack(packId).catch(() => 0)
  await getBackend().deleteAudioByPack(packId).catch(() => 0)
  await getBackend().deletePack(packId).catch(() => {})
}
export async function clearCetExamData(): Promise<void> {
  try { await getBackend().clear() } catch { /* 隐私模式下静默降级 */ }
}
