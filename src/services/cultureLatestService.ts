/* ================================================================
 * 每日滚动视频清单读取：远端优先 + 构建期快照兜底
 *
 * - 只请求同源静态 JSON，不新增 localStorage 键、不写任何状态到存储；
 * - fetch 用 no-store，配合 netlify.toml 的 no-cache 头避免拿到旧清单；
 * - 条目逐个过 isValidLatestItem 校验，任何不合规条目直接丢弃；
 * - 远端失败 / 空清单 / 超时均回退 bundle 内快照，页面永不白屏。
 * ================================================================ */

import type { CultureLatestItem, CultureLatestPayload } from '../lib/cultureLatest'
import { isValidLatestItem } from '../lib/cultureLatest'
import snapshotJson from '../data/culture-latest-snapshot.json'

const SNAPSHOT = snapshotJson as CultureLatestPayload

const FETCH_TIMEOUT_MS = 6000

export interface CultureLatestResult {
  items: CultureLatestItem[]
  source: 'remote' | 'snapshot'
  generatedAt: string
  note: string
}

/** 可注入 fetcher：冒烟可以在零网络环境演练远端成功与失败两条路径 */
type LatestFetcher = (url: string, init: RequestInit) => Promise<{ ok: boolean; status?: number; json: () => Promise<unknown> }>
let injectedFetcher: LatestFetcher | null = null
export function setCultureLatestFetcher(f: LatestFetcher | null): void {
  injectedFetcher = f
}
export function resetCultureLatestFetcher(): void {
  injectedFetcher = null
}

const snapshotResult = (): CultureLatestResult => ({
  items: (SNAPSHOT.items || []).filter(isValidLatestItem),
  source: 'snapshot',
  generatedAt: SNAPSHOT.generatedAt || '',
  note: '离线快照 · 展示上次同步的清单',
})

export async function loadCultureLatest(): Promise<CultureLatestResult> {
  const url = `${import.meta.env.BASE_URL}culture-latest.json`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const doFetch: LatestFetcher = injectedFetcher || ((u, init) => fetch(u, init))
    const res = await doFetch(url, { cache: 'no-store', signal: controller.signal })
    if (!res.ok) throw new Error(`HTTP ${res.status ?? 'error'}`)
    const data = (await res.json()) as Partial<CultureLatestPayload>
    const items = Array.isArray(data.items) ? data.items.filter(isValidLatestItem) : []
    if (!items.length) throw new Error('清单为空')
    return {
      items,
      source: 'remote',
      generatedAt: data.generatedAt || '',
      note: data.sourceNote || '',
    }
  } catch {
    return snapshotResult()
  } finally {
    clearTimeout(timer)
  }
}
