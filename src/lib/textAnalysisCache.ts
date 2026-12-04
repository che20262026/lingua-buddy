/**
 * [Token 治理] 文本解析会话缓存（内存 LRU，不跨刷新）
 * ------------------------------------------------------------------
 * 同一段 system + user 反复解析时直接复用历史结果，零请求、零 Token。
 * 只存在于当前页面会话；刷新即清空，不新增 localStorage 键、不碰 IndexedDB 版本。
 * 图片解析（imageDataUrl）不缓存——文本相同但图不同会误命中。
 */

export const TEXT_CACHE_VERSION = 'textcache:v1'
export const TEXT_CACHE_MAX_ENTRIES = 100

interface TextCacheEntry {
  key: string
  content: string
  at: number
}

/** 模块级单例：页面刷新即自然清空，符合「会话内 LRU」约定 */
const store = new Map<string, TextCacheEntry>()

/** 与视觉哈希同源的 Web Crypto + FNV 降级实现，纯函数便于冒烟直测 */
export async function hashForCache(text: string): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
    }
  } catch { /* 非安全上下文走确定性 FNV 兜底 */ }
  let h = 2166136261
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) }
  return `fnv-${(h >>> 0).toString(16)}`
}

/** 缓存键纳入 system / user / 可选维度，任一变化都不复用 */
export async function textCacheKey(system: string, user: string, extra = ''): Promise<string> {
  return `${TEXT_CACHE_VERSION}:${await hashForCache(`${system}\u0000${user}\u0000${extra}`)}`
}

/** 命中时把条目移到队尾（最近使用），保持 LRU 语义 */
export function getCachedAnalysis(key: string, now = Date.now()): string | null {
  const hit = store.get(key)
  if (!hit) return null
  store.delete(key)
  store.set(key, { ...hit, at: now })
  return hit.content
}

export function putCachedAnalysis(key: string, content: string, now = Date.now()): void {
  if (!key || !content) return
  store.delete(key)
  store.set(key, { key, content, at: now })
  while (store.size > TEXT_CACHE_MAX_ENTRIES) {
    const oldest = store.keys().next().value
    if (oldest === undefined) break
    store.delete(oldest)
  }
}

export function clearTextAnalysisCache(): void { store.clear() }

/** 冒烟可观测：当前会话缓存条数 */
export function textCacheSize(): number { return store.size }
