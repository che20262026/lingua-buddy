/**
 * [阶段 2 · 离线词库包] 独立 IndexedDB 库
 * ------------------------------------------------------------------
 * 为什么独立：主库 db.ts（lingua_buddy_store v1）、词典库 dictionaryDb.ts、
 * 视觉库 visionCache.ts 都被 smoke 冻结，升版本加表会触发哈希/版本断言。
 * 离线包是可下载、可删除的大资源，独立库生命周期更干净、零 localStorage 键。
 *
 * 三张表：
 * - offline_packs：包元数据（id/状态/SHA-256/词数/已下载片）
 * - lexicon_entries：词条正文，索引 ['lemmaNormalized','lang'] 与 'packId'
 * - offline_pack_chunks：断点续传记录（每片 sha + 字节数）
 *
 * 约定（沿用 db.ts / dictionaryDb.ts 成熟模式）：
 * - 所有方法都不抛错，失败返回安全默认值；
 * - 提供注入替身 setOfflinePackBackend，便于 jsdom 冒烟验证；
 * - 清空由 useAppStore.resetAll 调用 clearOfflinePacks()。
 */
import type { OfflinePackMeta, LexiconEntry, PackChunkRecord } from '../services/offlinePackTypes'

export const OFFLINE_DB_NAME = 'lingua_offline_store'
export const OFFLINE_DB_VERSION = 1
export const STORE_PACKS = 'offline_packs'
export const STORE_ENTRIES = 'lexicon_entries'
export const STORE_CHUNKS = 'offline_pack_chunks'
export const IDX_LEMMA_LANG = 'byLemmaLang'
export const IDX_PACK = 'byPack'

export interface OfflinePackBackend {
  putPack: (meta: OfflinePackMeta) => Promise<void>
  getPack: (id: string) => Promise<OfflinePackMeta | null>
  listPacks: () => Promise<OfflinePackMeta[]>
  deletePack: (id: string) => Promise<void>
  putEntries: (entries: LexiconEntry[]) => Promise<void>
  getEntry: (normalized: string, lang: string) => Promise<LexiconEntry | null>
  queryByPrefix: (prefix: string, lang: string, limit: number) => Promise<LexiconEntry[]>
  deleteEntriesByPack: (packId: string) => Promise<void>
  putChunk: (rec: PackChunkRecord) => Promise<void>
  getChunk: (packId: string, index: number) => Promise<PackChunkRecord | null>
  deleteChunksByPack: (packId: string) => Promise<void>
  clear: () => Promise<void>
}

/* ---------------- 内存降级后端（隐私模式 / IndexedDB 不可用） ---------------- */

export function createMemoryOfflineBackend(): OfflinePackBackend {
  const packs = new Map<string, OfflinePackMeta>()
  const entries = new Map<string, LexiconEntry>()
  const chunks = new Map<string, PackChunkRecord>()
  const chunkKey = (p: string, i: number) => `${p}:${i}`
  return {
    async putPack(m) { packs.set(m.id, m) },
    async getPack(id) { return packs.get(id) ?? null },
    async listPacks() { return [...packs.values()] },
    async deletePack(id) { packs.delete(id) },
    async putEntries(list) { for (const e of list) entries.set(e.id, e) },
    async getEntry(normalized, lang) {
      for (const e of entries.values()) if (e.lemmaNormalized === normalized && e.lang === lang) return e
      return null
    },
    async queryByPrefix(prefix, lang, limit) {
      const p = prefix.toLowerCase()
      return [...entries.values()]
        .filter((e) => e.lang === lang && e.lemmaNormalized.startsWith(p))
        .slice(0, limit)
    },
    async deleteEntriesByPack(packId) {
      for (const [k, e] of entries) if (e.packId === packId) entries.delete(k)
    },
    async putChunk(rec) { chunks.set(chunkKey(rec.packId, rec.index), rec) },
    async getChunk(packId, index) { return chunks.get(chunkKey(packId, index)) ?? null },
    async deleteChunksByPack(packId) {
      for (const [k, c] of chunks) if (c.packId === packId) chunks.delete(k)
    },
    async clear() { packs.clear(); entries.clear(); chunks.clear() },
  }
}

/* ---------------- 注入替身（冒烟用） ---------------- */

let injected: OfflinePackBackend | null = null
export function setOfflinePackBackend(backend: OfflinePackBackend | null): void { injected = backend }
export function getOfflinePackBackend(): OfflinePackBackend | null { return injected }
export function isPersistentOfflineBackend(): boolean {
  return injected === null && typeof indexedDB !== 'undefined'
}

/* ---------------- 原生 IndexedDB 实现 ---------------- */

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return }
    let req: IDBOpenDBRequest
    try { req = indexedDB.open(OFFLINE_DB_NAME, OFFLINE_DB_VERSION) }
    catch (err) { reject(err); return }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_PACKS)) {
        db.createObjectStore(STORE_PACKS, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
        const s = db.createObjectStore(STORE_ENTRIES, { keyPath: 'id' })
        s.createIndex(IDX_LEMMA_LANG, ['lemmaNormalized', 'lang'], { unique: false })
        s.createIndex(IDX_PACK, 'packId', { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        const c = db.createObjectStore(STORE_CHUNKS, { keyPath: 'key' })
        c.createIndex(IDX_PACK, 'packId', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('IndexedDB blocked'))
  })
}

/** 单表事务：把 IDBRequest 包成 Promise，任何异常都 close db 后 reject */
function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    let request: IDBRequest<T>
    try {
      const transaction = db.transaction(store, mode)
      request = run(transaction.objectStore(store))
    } catch (err) {
      db.close()
      reject(err)
      return
    }
    request.onsuccess = () => { resolve(request.result); db.close() }
    request.onerror = () => { reject(request.error); db.close() }
  }))
}

/** 批量写：一个事务写 500 条，避免逐条开事务拖慢 UI */
function putEntriesBatch(entries: LexiconEntry[]): Promise<void> {
  return openDb().then((db) => new Promise<void>((resolve, reject) => {
    try {
      const transaction = db.transaction(STORE_ENTRIES, 'readwrite')
      const store = transaction.objectStore(STORE_ENTRIES)
      for (const e of entries) store.put(e)
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => { db.close(); reject(transaction.error) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    } catch (err) {
      db.close()
      reject(err)
    }
  }))
}

const nativeBackend: OfflinePackBackend = {
  async putPack(m) { await tx(STORE_PACKS, 'readwrite', (s) => s.put(m) as IDBRequest<IDBValidKey>) },
  async getPack(id) {
    try { return (await tx<OfflinePackMeta | undefined>(STORE_PACKS, 'readonly', (s) => s.get(id))) ?? null }
    catch { return null }
  },
  async listPacks() {
    try { return (await tx<OfflinePackMeta[]>(STORE_PACKS, 'readonly', (s) => s.getAll())) ?? [] }
    catch { return [] }
  },
  async deletePack(id) { await tx(STORE_PACKS, 'readwrite', (s) => s.delete(id) as IDBRequest<undefined>) },
  async putEntries(list) { if (list.length) await putEntriesBatch(list) },
  async getEntry(normalized, lang) {
    try {
      const req = await tx<LexiconEntry | undefined>(STORE_ENTRIES, 'readonly',
        (s) => s.index(IDX_LEMMA_LANG).get([normalized, lang]))
      return req ?? null
    } catch { return null }
  },
  async queryByPrefix(prefix, lang, limit) {
    try {
      const range = IDBKeyRange.bound([prefix, lang], [prefix + '\uffff', lang])
      const rows = await tx<LexiconEntry[]>(STORE_ENTRIES, 'readonly',
        (s) => s.index(IDX_LEMMA_LANG).getAll(range, limit))
      return rows ?? []
    } catch { return [] }
  },
  async deleteEntriesByPack(packId) {
    await openDb().then((db) => new Promise<void>((resolve, reject) => {
      try {
        const transaction = db.transaction(STORE_ENTRIES, 'readwrite')
        const idx = transaction.objectStore(STORE_ENTRIES).index(IDX_PACK)
        const req = idx.getAllKeys(IDBKeyRange.only(packId))
        req.onsuccess = () => {
          const store = transaction.objectStore(STORE_ENTRIES)
          for (const key of req.result) store.delete(key)
        }
        transaction.oncomplete = () => { db.close(); resolve() }
        transaction.onerror = () => { db.close(); reject(transaction.error) }
      } catch (err) { db.close(); reject(err) }
    }))
  },
  async putChunk(rec) { await tx(STORE_CHUNKS, 'readwrite', (s) => s.put(rec) as IDBRequest<IDBValidKey>) },
  async getChunk(packId, index) {
    try {
      return (await tx<PackChunkRecord | undefined>(STORE_CHUNKS, 'readonly',
        (s) => s.get(`${packId}:${index}`))) ?? null
    } catch { return null }
  },
  async deleteChunksByPack(packId) {
    await openDb().then((db) => new Promise<void>((resolve, reject) => {
      try {
        const transaction = db.transaction(STORE_CHUNKS, 'readwrite')
        const idx = transaction.objectStore(STORE_CHUNKS).index(IDX_PACK)
        const req = idx.getAllKeys(IDBKeyRange.only(packId))
        req.onsuccess = () => {
          const store = transaction.objectStore(STORE_CHUNKS)
          for (const key of req.result) store.delete(key)
        }
        transaction.oncomplete = () => { db.close(); resolve() }
        transaction.onerror = () => { db.close(); reject(transaction.error) }
      } catch (err) { db.close(); reject(err) }
    }))
  },
  async clear() {
    await openDb().then((db) => new Promise<void>((resolve, reject) => {
      try {
        const transaction = db.transaction([STORE_PACKS, STORE_ENTRIES, STORE_CHUNKS], 'readwrite')
        transaction.objectStore(STORE_PACKS).clear()
        transaction.objectStore(STORE_ENTRIES).clear()
        transaction.objectStore(STORE_CHUNKS).clear()
        transaction.oncomplete = () => { db.close(); resolve() }
        transaction.onerror = () => { db.close(); reject(transaction.error) }
      } catch (err) { db.close(); reject(err) }
    }))
  },
}

function backend(): OfflinePackBackend {
  return injected ?? (typeof indexedDB !== 'undefined' ? nativeBackend : createMemoryOfflineBackend())
}

/* ---------------- 对外 API：全部吞异常，永不打断 UI ---------------- */

export async function putPack(meta: OfflinePackMeta): Promise<boolean> {
  try { await backend().putPack(meta); return true } catch { return false }
}
export async function getPack(id: string): Promise<OfflinePackMeta | null> {
  try { return await backend().getPack(id) } catch { return null }
}
export async function listOfflinePacks(): Promise<OfflinePackMeta[]> {
  try { return await backend().listPacks() } catch { return [] }
}
export async function deletePackMeta(id: string): Promise<void> {
  try { await backend().deletePack(id) } catch { /* 离线兜底 */ }
}
export async function putLexiconEntries(entries: LexiconEntry[]): Promise<boolean> {
  try { await backend().putEntries(entries); return true } catch { return false }
}
export async function getLexiconEntry(normalized: string, lang: string): Promise<LexiconEntry | null> {
  try { return await backend().getEntry(normalized, lang) } catch { return null }
}
export async function queryLexiconPrefix(prefix: string, lang: string, limit = 20): Promise<LexiconEntry[]> {
  try { return await backend().queryByPrefix(prefix, lang, limit) } catch { return [] }
}
export async function deletePackEntries(packId: string): Promise<void> {
  try { await backend().deleteEntriesByPack(packId) } catch { /* 离线兜底 */ }
}
export async function putPackChunk(rec: PackChunkRecord): Promise<void> {
  try { await backend().putChunk(rec) } catch { /* 离线兜底 */ }
}
export async function getPackChunk(packId: string, index: number): Promise<PackChunkRecord | null> {
  try { return await backend().getChunk(packId, index) } catch { return null }
}
export async function deletePackChunks(packId: string): Promise<void> {
  try { await backend().deleteChunksByPack(packId) } catch { /* 离线兜底 */ }
}
export async function clearOfflinePacks(): Promise<void> {
  try { await backend().clear() } catch { /* 离线兜底：清空失败不影响主数据 */ }
}
