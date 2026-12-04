/**
 * [大肥鱼长短期记忆] 独立 IndexedDB 库
 * ------------------------------------------------------------------
 * 新建独立库而不是给现有库升版本：db.ts / dictionaryDb.ts / visionCache.ts /
 * offlinePackDb.ts 的版本号都被 smoke 逐字冻结，升版本会破坏既有基线。
 * 零 localStorage 键；无 IndexedDB 时整体降级到内存 backend，方法永不抛错。
 */

export const MEMORY_DB_NAME = 'lingua_freetalk_store'
export const MEMORY_DB_VERSION = 1
export const MEMORY_STORE = 'free_talk_memory'

export interface FreeTalkMemoryRecord {
  /** keyPath，与 FAT_FISH_CHARACTERS 的 id 对齐 */
  characterId: string
  summary: string
  updatedAt: number
}

export interface FreeTalkMemoryBackend {
  readonly kind: 'indexeddb' | 'memory'
  get(characterId: string): Promise<FreeTalkMemoryRecord | null>
  put(record: FreeTalkMemoryRecord): Promise<boolean>
  delete(characterId: string): Promise<boolean>
  list(): Promise<FreeTalkMemoryRecord[]>
}

/** 内存替身：冒烟注入用，也是无 IndexedDB 环境的降级路径 */
export function createMemoryFreeTalkBackend(): FreeTalkMemoryBackend {
  const store = new Map<string, FreeTalkMemoryRecord>()
  return {
    kind: 'memory',
    async get(characterId) { return store.get(String(characterId)) || null },
    async put(record) {
      if (!record?.characterId) return false
      store.set(record.characterId, { ...record })
      return true
    },
    async delete(characterId) { return store.delete(String(characterId)) },
    async list() { return [...store.values()].map((r) => ({ ...r })) },
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(MEMORY_DB_NAME, MEMORY_DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(MEMORY_STORE)) {
        db.createObjectStore(MEMORY_STORE, { keyPath: 'characterId' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function idbBackend(): FreeTalkMemoryBackend {
  const tx = async (mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest) => {
    const db = await openDb()
    return new Promise<unknown>((resolve, reject) => {
      const t = db.transaction(MEMORY_STORE, mode)
      const req = run(t.objectStore(MEMORY_STORE))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
      t.oncomplete = () => db.close()
    })
  }
  return {
    kind: 'indexeddb',
    async get(characterId) {
      const raw = await tx('readonly', (s) => s.get(String(characterId)))
      return (raw as FreeTalkMemoryRecord) || null
    },
    async put(record) {
      if (!record?.characterId) return false
      await tx('readwrite', (s) => s.put(record))
      return true
    },
    async delete(characterId) {
      await tx('readwrite', (s) => s.delete(String(characterId)))
      return true
    },
    async list() { return (await tx('readonly', (s) => s.getAll())) as FreeTalkMemoryRecord[] },
  }
}

let injected: FreeTalkMemoryBackend | null = null
let fallback: FreeTalkMemoryBackend | null = null

/** 冒烟/测试注入；传 null 恢复真实后端 */
export function setFreeTalkMemoryBackend(backend: FreeTalkMemoryBackend | null): void {
  injected = backend
}

export async function getFreeTalkMemoryBackend(): Promise<FreeTalkMemoryBackend> {
  if (injected) return injected
  try {
    if (typeof indexedDB === 'undefined') throw new Error('no indexedDB')
    return idbBackend()
  } catch {
    if (!fallback) fallback = createMemoryFreeTalkBackend()
    return fallback
  }
}

/** 四个出口全部吞掉异常：记忆是增强层，绝不能让对话因为存储失败而中断 */
export async function getFreeTalkMemory(characterId: string): Promise<FreeTalkMemoryRecord | null> {
  try { return await (await getFreeTalkMemoryBackend()).get(characterId) } catch { return null }
}

export async function putFreeTalkMemory(record: FreeTalkMemoryRecord): Promise<boolean> {
  try { return await (await getFreeTalkMemoryBackend()).put(record) } catch { return false }
}

export async function deleteFreeTalkMemory(characterId: string): Promise<boolean> {
  try { return await (await getFreeTalkMemoryBackend()).delete(characterId) } catch { return false }
}

export async function listFreeTalkMemories(): Promise<FreeTalkMemoryRecord[]> {
  try { return await (await getFreeTalkMemoryBackend()).list() } catch { return [] }
}
