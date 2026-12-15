/**
 * [自定义词库 · 阶段 1] 独立 IndexedDB 库
 * ------------------------------------------------------------------
 * 设计依据（只读排查结论 A）：
 * - 主库 db.ts（lingua_buddy_store v1）被 smoke 锁死，升版本加表会破坏冻结基线；
 * - 项目惯例是「一类大数据一个独立库」（离线包 / CET / 词典 / 视觉缓存皆如此）；
 * - 因此自定义词库落在独立库 lingua_custom_store v1，零 localStorage 键。
 *
 * 两张表：
 * - custom_wordbooks：词库元数据（id/name/lang/词数/schemaVersion）
 * - custom_words：词条正文，索引 byBook=bookId、byLemmaLang=[lemmaNormalized,lang]
 *
 * 约定（沿用 offlinePackDb.ts 成熟模式）：
 * - 所有方法都不抛错，失败返回安全默认值；
 * - 提供注入替身 setCustomWordBackend / createMemoryCustomBackend，便于 jsdom 冒烟验证；
 * - 清空由 useAppStore.resetAll 调用 clearCustomWords()。
 *
 * 阶段 1 词形规范化与 cleanse 均在本文件内完成，不依赖 wordLabFlow，避免把整套词场
 * 依赖拉进词库中心首屏；normalizeLemma 与 normalizeSpelling 语义一致（NFC+小写+trim）。
 */

/** 词库语言：auto = 由导入词形自动识别（含西里尔字符判 ru，否则 en） */
export type CustomLang = 'en' | 'ru' | 'auto'

/** 词库元数据（custom_wordbooks 表） */
export interface CustomWordbook {
  id: string
  name: string
  lang: CustomLang
  createdAt: number
  updatedAt: number
  wordCount: number
  schemaVersion: number
}

/** 词条释义（与 LexiconEntry.senses 同构，便于阶段 4 注入词场） */
export interface CustomSense {
  def: string
  defEn?: string
  examples: string[]
}

/**
 * 词条补全状态：
 * - pending：未补全 / 补全失败，可重试
 * - demo：本地演示补全（Mock 或远程降级），释义非真实 AI，UI 必须标注「演示」
 * - ready：真实 AI 补全成功
 * - error：补全过程异常（保留词形，允许重试）
 */
export type CustomWordStatus = 'pending' | 'demo' | 'ready' | 'error'

/** 词条正文（custom_words 表） */
export interface CustomWord {
  id: string
  bookId: string
  lemma: string
  lemmaNormalized: string
  lang: 'en' | 'ru'
  pos: string
  ipaOrStress: string
  senses: CustomSense[]
  level: string
  tags: string[]
  media?: { id: string; hasIllustration: boolean }
  /** 阶段 2 AI 补全状态；新录入的词条一律 pending */
  status?: CustomWordStatus
  /** 统一来源标记，阶段 4 注入词场时写入 tags[1] */
  source: string
  createdAt: number
  updatedAt: number
}

export const CUSTOM_DB_NAME = 'lingua_custom_store'
export const CUSTOM_DB_VERSION = 1
export const STORE_BOOKS = 'custom_wordbooks'
export const STORE_WORDS = 'custom_words'
export const IDX_BOOK = 'byBook'
export const IDX_LEMMA_LANG = 'byLemmaLang'
export const MAX_WORDS_PER_IMPORT = 100

/* ---------------- 本地清洗纯函数（无副作用，可单测） ---------------- */

/** NFC + 小写 + trim；与 wordLabFlow.normalizeSpelling 等价 */
export function normalizeLemma(s: string): string {
  return (s || '').normalize('NFC').toLowerCase().trim()
}

/** 自动识别语言：出现任一西里尔字母即判 ru，否则 en */
export function detectLemmaLang(lemma: string): 'en' | 'ru' {
  return /[\u0400-\u052F]/.test(lemma) ? 'ru' : 'en'
}

/**
 * 多行/逗号/分号/空白分词 + 非法字符拦截。
 * 合法字符：拉丁/西里尔字母、数字、连字符、撇号、词内空格（如 phrasal verb）。
 * 单词长度上限 64，防止粘贴整段文本撑爆存储。
 */
export function parseLemmaInput(raw: string): string[] {
  if (!raw) return []
  return raw
    .split(/[\n\r,，;；\t]+|\s{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((s) => (s.includes(' ') ? [s] : s.split(/\s+/)))
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 64 && /^[\p{L}\p{N}'’\- ]+$/u.test(s))
}

/** 同一次导入内按 lemmaNormalized 去重；返回保留原始大小写的词形 */
export function dedupeLemmas(lemmas: string[], lang: 'en' | 'ru'): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const lemma of lemmas) {
    const key = `${normalizeLemma(lemma)}|${lang}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(lemma)
  }
  return out
}

/** 生成稳定唯一 id（无第三方依赖、无 localStorage） */
export function makeCustomId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/* ---------------- Backend 契约 ---------------- */

export interface CustomWordBackend {
  putBook: (book: CustomWordbook) => Promise<void>
  getBook: (id: string) => Promise<CustomWordbook | null>
  listBooks: () => Promise<CustomWordbook[]>
  deleteBook: (id: string) => Promise<void>
  putWords: (words: CustomWord[]) => Promise<void>
  listWordsByBook: (bookId: string) => Promise<CustomWord[]>
  getWord: (id: string) => Promise<CustomWord | null>
  findWord: (normalized: string, lang: string) => Promise<CustomWord | null>
  deleteWordsByBook: (bookId: string) => Promise<void>
  /** 阶段 3：按 id 精确删除单条 / 多条词条（幂等，删不存在的 id 无副作用） */
  deleteWordsByIds: (ids: string[]) => Promise<void>
  clear: () => Promise<void>
}

/* ---------------- 内存降级后端（隐私模式 / IndexedDB 不可用 / 冒烟替身） ---------------- */

export function createMemoryCustomBackend(): CustomWordBackend {
  const books = new Map<string, CustomWordbook>()
  const words = new Map<string, CustomWord>()
  return {
    async putBook(b) { books.set(b.id, b) },
    async getBook(id) { return books.get(id) ?? null },
    async listBooks() { return [...books.values()] },
    async deleteBook(id) { books.delete(id) },
    async putWords(list) { for (const w of list) words.set(w.id, w) },
    async listWordsByBook(bookId) { return [...words.values()].filter((w) => w.bookId === bookId) },
    async getWord(id) { return words.get(id) ?? null },
    async findWord(normalized, lang) {
      for (const w of words.values()) if (w.lemmaNormalized === normalized && w.lang === lang) return w
      return null
    },
    async deleteWordsByBook(bookId) {
      for (const [k, w] of words) if (w.bookId === bookId) words.delete(k)
    },
    async deleteWordsByIds(ids) { for (const id of ids) words.delete(id) },
    async clear() { books.clear(); words.clear() },
  }
}

/* ---------------- 注入替身（冒烟用） ---------------- */

let injected: CustomWordBackend | null = null
export function setCustomWordBackend(backend: CustomWordBackend | null): void { injected = backend }
export function getCustomWordBackend(): CustomWordBackend | null { return injected }
export function isPersistentCustomBackend(): boolean {
  return injected === null && typeof indexedDB !== 'undefined'
}

/* ---------------- 原生 IndexedDB 实现 ---------------- */

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return }
    let req: IDBOpenDBRequest
    try { req = indexedDB.open(CUSTOM_DB_NAME, CUSTOM_DB_VERSION) }
    catch (err) { reject(err); return }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' })
      }
      if (!db.objectStoreNames.contains(STORE_WORDS)) {
        const s = db.createObjectStore(STORE_WORDS, { keyPath: 'id' })
        s.createIndex(IDX_BOOK, 'bookId', { unique: false })
        s.createIndex(IDX_LEMMA_LANG, ['lemmaNormalized', 'lang'], { unique: false })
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

/** 批量写：一个事务写完，避免逐条开事务拖慢 UI（单次上限 100 词） */
function putWordsBatch(words: CustomWord[]): Promise<void> {
  return openDb().then((db) => new Promise<void>((resolve, reject) => {
    try {
      const transaction = db.transaction(STORE_WORDS, 'readwrite')
      const store = transaction.objectStore(STORE_WORDS)
      for (const w of words) store.put(w)
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => { db.close(); reject(transaction.error) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    } catch (err) {
      db.close()
      reject(err)
    }
  }))
}

/** 按索引删词条：先在只读事务取 key，再在同一 readwrite 事务里逐条删 */
function deleteWordsByBookNative(bookId: string): Promise<void> {
  return openDb().then((db) => new Promise<void>((resolve, reject) => {
    try {
      const transaction = db.transaction(STORE_WORDS, 'readwrite')
      const idx = transaction.objectStore(STORE_WORDS).index(IDX_BOOK)
      const req = idx.getAllKeys(IDBKeyRange.only(bookId))
      req.onsuccess = () => {
        const store = transaction.objectStore(STORE_WORDS)
        for (const key of req.result) store.delete(key)
      }
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => { db.close(); reject(transaction.error) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    } catch (err) { db.close(); reject(err) }
  }))
}

/** 阶段 3：按 id 精确删除词条：同一 readwrite 事务逐条 delete，空数组直接返回 */
function deleteWordsByIdsNative(ids: string[]): Promise<void> {
  if (!ids.length) return Promise.resolve()
  return openDb().then((db) => new Promise<void>((resolve, reject) => {
    try {
      const transaction = db.transaction(STORE_WORDS, 'readwrite')
      const store = transaction.objectStore(STORE_WORDS)
      for (const id of ids) store.delete(id)
      transaction.oncomplete = () => { db.close(); resolve() }
      transaction.onerror = () => { db.close(); reject(transaction.error) }
      transaction.onabort = () => { db.close(); reject(transaction.error) }
    } catch (err) { db.close(); reject(err) }
  }))
}

const nativeBackend: CustomWordBackend = {
  async putBook(b) { await tx(STORE_BOOKS, 'readwrite', (s) => s.put(b) as IDBRequest<IDBValidKey>) },
  async getBook(id) {
    try { return (await tx<CustomWordbook | undefined>(STORE_BOOKS, 'readonly', (s) => s.get(id))) ?? null }
    catch { return null }
  },
  async listBooks() {
    try { return (await tx<CustomWordbook[]>(STORE_BOOKS, 'readonly', (s) => s.getAll())) ?? [] }
    catch { return [] }
  },
  async deleteBook(id) { await tx(STORE_BOOKS, 'readwrite', (s) => s.delete(id) as IDBRequest<undefined>) },
  async putWords(list) { if (list.length) await putWordsBatch(list) },
  async listWordsByBook(bookId) {
    try {
      return (await tx<CustomWord[]>(STORE_WORDS, 'readonly',
        (s) => s.index(IDX_BOOK).getAll(IDBKeyRange.only(bookId)))) ?? []
    } catch { return [] }
  },
  async getWord(id) {
    try { return (await tx<CustomWord | undefined>(STORE_WORDS, 'readonly', (s) => s.get(id))) ?? null }
    catch { return null }
  },
  async findWord(normalized, lang) {
    try {
      return (await tx<CustomWord | undefined>(STORE_WORDS, 'readonly',
        (s) => s.index(IDX_LEMMA_LANG).get([normalized, lang]))) ?? null
    } catch { return null }
  },
  async deleteWordsByBook(bookId) {
    try { await deleteWordsByBookNative(bookId) } catch { /* 离线兜底 */ }
  },
  async deleteWordsByIds(ids) {
    try { await deleteWordsByIdsNative(ids) } catch { /* 离线兜底 */ }
  },
  async clear() {
    await openDb().then((db) => new Promise<void>((resolve, reject) => {
      try {
        const transaction = db.transaction([STORE_BOOKS, STORE_WORDS], 'readwrite')
        transaction.objectStore(STORE_BOOKS).clear()
        transaction.objectStore(STORE_WORDS).clear()
        transaction.oncomplete = () => { db.close(); resolve() }
        transaction.onerror = () => { db.close(); reject(transaction.error) }
        transaction.onabort = () => { db.close(); reject(transaction.error) }
      } catch (err) { db.close(); reject(err) }
    }))
  },
}

function backend(): CustomWordBackend {
  return injected ?? (typeof indexedDB !== 'undefined' ? nativeBackend : createMemoryCustomBackend())
}

/* ---------------- 对外 API：全部吞异常，永不打断 UI ---------------- */

export async function putCustomBook(book: CustomWordbook): Promise<boolean> {
  try { await backend().putBook(book); return true } catch { return false }
}
export async function getCustomBook(id: string): Promise<CustomWordbook | null> {
  try { return await backend().getBook(id) } catch { return null }
}
export async function listCustomBooks(): Promise<CustomWordbook[]> {
  try { return await backend().listBooks() } catch { return [] }
}
export async function deleteCustomBook(id: string): Promise<void> {
  try { await backend().deleteBook(id) } catch { /* 离线兜底 */ }
}
export async function putCustomWords(words: CustomWord[]): Promise<boolean> {
  try { await backend().putWords(words); return true } catch { return false }
}
export async function listCustomWords(bookId: string): Promise<CustomWord[]> {
  try { return await backend().listWordsByBook(bookId) } catch { return [] }
}
export async function getCustomWord(id: string): Promise<CustomWord | null> {
  try { return await backend().getWord(id) } catch { return null }
}
export async function findCustomWord(normalized: string, lang: string): Promise<CustomWord | null> {
  try { return await backend().findWord(normalized, lang) } catch { return null }
}
export async function deleteCustomBookWords(bookId: string): Promise<void> {
  try { await backend().deleteWordsByBook(bookId) } catch { /* 离线兜底 */ }
}
/** 阶段 3：按 id 精确删除单条词条（幂等） */
export async function deleteCustomWord(id: string): Promise<void> {
  try { await backend().deleteWordsByIds([id]) } catch { /* 离线兜底 */ }
}
/** 阶段 3：按 id 批量删除词条（幂等，空数组安全） */
export async function deleteCustomWords(ids: string[]): Promise<void> {
  try { await backend().deleteWordsByIds(ids) } catch { /* 离线兜底 */ }
}
export async function clearCustomWords(): Promise<void> {
  try { await backend().clear() } catch { /* 离线兜底：清空失败不影响主数据 */ }
}

/** 幂等覆盖写：补全后的词条整条 put 回库（keyPath id，重复写同一 id 无副作用） */
export async function patchCustomWords(words: CustomWord[]): Promise<boolean> {
  try { await backend().putWords(words); return true } catch { return false }
}

/**
 * 更新词库元数据的幂等方法：读旧值 → 合并补丁 → put 回去。
 * 只改传入的字段，createdAt / schemaVersion 等保持不变；读不到旧值时安全跳过。
 */
export async function patchCustomBook(
  id: string,
  patch: Partial<Pick<CustomWordbook, 'name' | 'lang' | 'wordCount' | 'updatedAt'>>,
): Promise<boolean> {
  try {
    const old = await backend().getBook(id)
    if (!old) return false
    await backend().putBook({ ...old, ...patch, id, updatedAt: patch.updatedAt ?? Date.now() })
    return true
  } catch { return false }
}
