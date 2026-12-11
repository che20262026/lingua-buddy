/**
 * 数据备份导出 —— 把本机全部学习数据打包成一份可下载的 JSON
 * ------------------------------------------------------------------
 * 覆盖范围（健壮性巡检补齐）：
 *   · localStorage 31 键：main storage.ts 的 KEYS 全量，逐键原样保存字符串；
 *   · IndexedDB 6 库的 12 张表：
 *       lingua_buddy_store     library_books / culture_media（大文本）
 *       lingua_freetalk_store  free_talk_memory（鱼的记忆）
 *       lingua_cet_exam_store  cet_exam_sets / cet_exam_packs / cet_exam_progress（真题）
 *                              cet_audio_blobs（听力音频，skipContent：仅列清单不导出二进制）
 *       lingua_offline_store   offline_packs / lexicon_entries / offline_pack_chunks（离线词库包）
 *       lingua_query_store     dict_packs（离线词典）
 *       lingua_vision_store    vision_cache（OCR 缓存）
 *
 * 铁律：
 *   - 不新增 localStorage 键：备份是「导出动作」，不落任何持久化标志；
 *   - 不碰 XP、不改任何业务数据，只读；
 *   - 任何单库读取失败都记进 warnings，绝不阻断其余数据导出；
 *   - 结构带 format/version/exportedAt，便于日后导入端识别与兼容升级。
 */

export const BACKUP_FORMAT = 'linguabuddy-backup'
export const BACKUP_VERSION = 1

/** 一个待导出的 IndexedDB 表 */
export interface BackupStoreRef {
  /** IndexedDB 数据库名 */
  db: string
  /** 数据库版本（打开时用；已存在则忽略） */
  version: number
  /** 对象存储表名 */
  store: string
  /** 人类可读标签，写进清单 */
  label: string
  /** 二进制大对象：列入清单但不导出内容，避免备份 JSON 膨胀到数百 MB */
  skipContent?: boolean
}

/**
 * 全部 IndexedDB 表清单。新增库/表时必须同步这里，
 * 冒烟用本清单逐项核对，防止「新增数据忘了纳入备份」。
 */
export const BACKUP_STORES: readonly BackupStoreRef[] = [
  { db: 'lingua_buddy_store', version: 1, store: 'library_books', label: '书籍全文' },
  { db: 'lingua_buddy_store', version: 1, store: 'culture_media', label: '文化长文' },
  { db: 'lingua_freetalk_store', version: 1, store: 'free_talk_memory', label: '鱼的记忆' },
  { db: 'lingua_cet_exam_store', version: 2, store: 'cet_exam_sets', label: '真题题目' },
  { db: 'lingua_cet_exam_store', version: 2, store: 'cet_exam_packs', label: '真题包索引' },
  { db: 'lingua_cet_exam_store', version: 2, store: 'cet_exam_progress', label: '真题进度' },
  { db: 'lingua_cet_exam_store', version: 2, store: 'cet_audio_blobs', label: '真题听力音频', skipContent: true },
  { db: 'lingua_offline_store', version: 1, store: 'offline_packs', label: '离线包索引' },
  { db: 'lingua_offline_store', version: 1, store: 'lexicon_entries', label: '离线词条' },
  { db: 'lingua_offline_store', version: 1, store: 'offline_pack_chunks', label: '离线包分块' },
  { db: 'lingua_query_store', version: 1, store: 'dict_packs', label: '离线词典' },
  { db: 'lingua_vision_store', version: 1, store: 'vision_cache', label: 'OCR 缓存' },
]

export interface BackupPayload {
  /** 格式标识，导入端据此识别 */
  format: string
  /** 结构版本，兼容升级用 */
  version: number
  /** 导出时间 ISO 字符串 */
  exportedAt: string
  /** 导出它的应用版本 */
  appVersion: string
  /** localStorage 31 键：键 → 原始字符串（可能为 null = 该键未写过） */
  localStorage: Record<string, string | null>
  /** IndexedDB 各表：db 名 → 表名 → 记录数组 */
  indexedDB: Record<string, Record<string, unknown[]>>
  /** 读取过程中降级的库（不阻断整体导出） */
  warnings: string[]
  /** 列入清单但因体积/二进制特性不导出内容的表 */
  skipped: string[]
  /** 各表记录数统计，便于用户核对 */
  counts: Record<string, number>
}

export interface BackupCollectOptions {
  /** 注入 localStorage 读取（测试用）；默认全局 localStorage */
  storage?: Pick<Storage, 'getItem'> | null
  /** 注入 IndexedDB 打开器（测试用）；默认全局 indexedDB */
  openDb?: BackupDbOpener | null
  /** 导出时间（测试用固定值） */
  now?: () => Date
}

export type BackupDbOpener = (name: string, version: number) => Promise<IDBDatabase>

/** 默认的 IndexedDB 打开器 */
function defaultOpenDb(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB 不可用')); return }
    let req: IDBOpenDBRequest
    try { req = indexedDB.open(name, version) } catch (err) { reject(err); return }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('打开数据库失败'))
    req.onblocked = () => reject(new Error('数据库被其他标签页占用'))
  })
}

/** 读取一个表的所有记录 */
function readStore(db: IDBDatabase, store: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction
    try { tx = db.transaction(store, 'readonly') } catch (err) { reject(err); return }
    let req: IDBRequest
    try { req = tx.objectStore(store).getAll() } catch (err) { reject(err); return }
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : [])
    req.onerror = () => reject(req.error ?? new Error('读取表失败'))
    tx.onerror = () => reject(tx.error ?? new Error('事务失败'))
    tx.onabort = () => reject(tx.error ?? new Error('事务中止'))
  })
}

/**
 * 收集完整备份快照。任何单表失败都进 warnings，不影响其余表。
 * keys 由调用方传入 storage.ts 的 KEYS（避免循环依赖）。
 */
export async function collectBackup(
  keys: readonly string[],
  opts: BackupCollectOptions = {},
): Promise<BackupPayload> {
  const storage = opts.storage === null ? null
    : (opts.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null))
  const open = opts.openDb ?? defaultOpenDb
  const now = opts.now ?? (() => new Date())

  const local: Record<string, string | null> = {}
  for (const key of keys) {
    try {
      local[key] = storage ? storage.getItem(key) : null
    } catch {
      local[key] = null
    }
  }

  const indexed: Record<string, Record<string, unknown[]>> = {}
  const counts: Record<string, number> = {}
  const warnings: string[] = []
  const skipped: string[] = []
  /** 同一 db 只 open 一次，复用连接读完所有表后关闭 */
  const dbCache = new Map<string, IDBDatabase>()

  for (const ref of BACKUP_STORES) {
    const label = `${ref.db}/${ref.store}（${ref.label}）`
    if (ref.skipContent) {
      if (!indexed[ref.db]) indexed[ref.db] = {}
      indexed[ref.db][ref.store] = []
      counts[label] = 0
      skipped.push(`${label}：二进制音频体积较大，可在真题页重新下载`)
      continue
    }
    try {
      let db = dbCache.get(ref.db)
      if (!db) {
        db = await open(ref.db, ref.version)
        dbCache.set(ref.db, db)
      }
      const rows = await readStore(db, ref.store)
      if (!indexed[ref.db]) indexed[ref.db] = {}
      indexed[ref.db][ref.store] = rows
      counts[label] = rows.length
    } catch (err) {
      warnings.push(`${label}：${err instanceof Error ? err.message : '读取失败'}`)
      if (!indexed[ref.db]) indexed[ref.db] = {}
      indexed[ref.db][ref.store] = []
      counts[label] = 0
    }
  }

  // 关闭所有打开的连接
  for (const db of dbCache.values()) {
    try { db.close() } catch { /* 忽略 */ }
  }

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now().toISOString(),
    appVersion: '1.0.0',
    localStorage: local,
    indexedDB: indexed,
    warnings,
    skipped,
    counts,
  }
}

/** 序列化为带缩进的 JSON（下载体积可控，可读性优先） */
export function serializeBackup(payload: BackupPayload): string {
  return JSON.stringify(payload, null, 2)
}

/** 生成文件名：linguabuddy-backup-YYYYMMDD-HHmm.json */
export function backupFileName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `linguabuddy-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.json`
}

/** 触发浏览器下载；返回是否成功发起（jsdom 无 URL.createObjectURL 时降级为 false） */
export function downloadBackup(json: string, fileName: string): boolean {
  try {
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName
    a.rel = 'noopener'
    document.body.appendChild(a)
    a.click()
    a.remove()
    // 延迟回收，避免部分浏览器尚未开始下载就 revoke
    window.setTimeout(() => {
      try { URL.revokeObjectURL(url) } catch { /* 忽略 */ }
    }, 1000)
    return true
  } catch {
    return false
  }
}
