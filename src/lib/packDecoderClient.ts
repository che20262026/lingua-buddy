/* ================================================================
 * 离线包解码 Worker 客户端（单例 + 回退）
 * ----------------------------------------------------------------
 * 能力检测：无 Worker / 构造失败 → workerAvailable() 返回 false，
 * 调用方回退到主线程原路径（jsdom 冒烟、老浏览器均走这条）。
 * 单例 Worker 复用，避免每次下载都新建线程；每次请求带自增 id 匹配响应。
 * ================================================================ */
export interface DecodedPack { rows: unknown[]; text: string }

let worker: Worker | null = null
let createTried = false
let seq = 0
const pending = new Map<number, { resolve: (r: DecodedPack) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()

function ensureWorker(): Worker | null {
  if (createTried) return worker
  createTried = true
  try {
    if (typeof Worker === 'undefined') return null
    worker = new Worker(new URL('../workers/packDecoder.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; rows?: unknown[]; text?: string; error?: string }>) => {
      const slot = pending.get(e.data.id)
      if (!slot) return
      pending.delete(e.data.id)
      clearTimeout(slot.timer)
      if (e.data.ok && Array.isArray(e.data.rows)) slot.resolve({ rows: e.data.rows, text: e.data.text || '' })
      else slot.reject(new Error(e.data.error || 'decode failed'))
    }
    worker.onerror = () => {
      /* Worker 整体失败：清掉所有等待，让调用方回退主线程 */
      for (const [id, slot] of pending) {
        clearTimeout(slot.timer)
        slot.reject(new Error('worker error'))
        pending.delete(id)
      }
      worker?.terminate()
      worker = null
    }
    return worker
  } catch {
    return null
  }
}

export function workerAvailable(): boolean { return ensureWorker() !== null }

/**
 * 在 Worker 中解压 + 解析整包为行数组。超时（默认 30s）或失败时 reject，
 * 调用方 catch 后回退主线程路径，绝不阻断下载流程。
 */
export function decodePackInWorker(bytes: Uint8Array, gzip: boolean, timeoutMs = 30_000): Promise<DecodedPack> {
  const w = ensureWorker()
  if (!w) return Promise.reject(new Error('Worker unavailable'))
  const id = ++seq
  const copy = bytes.slice()
  return new Promise<DecodedPack>((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('decode timeout')) }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try { w.postMessage({ id, bytes: copy.buffer, gzip }) }
    catch (err) { pending.delete(id); clearTimeout(timer); reject(err as Error) }
  })
}
