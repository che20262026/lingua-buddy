/**
 * [全局返回] 弹窗 / 浮层抢占返回键的模块级栈。
 *
 * 规则：popstate 到达时，先问这个栈有没有打开的浮层；有就关最上面那个，
 * 并且「吃掉」这次返回（由 useAppBack 补回 history 层，不切换 view）。
 * 纯内存，不新增 localStorage 键；同一个 close 函数重复注册幂等。
 */

export type OverlayClose = () => void

/** 栈项带一个 id，便于调试与断言；close 必须幂等可重入 */
export interface OverlayEntry {
  id: string
  close: OverlayClose
}

let stack: OverlayEntry[] = []

/** 注册一个打开中的浮层，返回注销函数（在 useEffect cleanup 里调用） */
export function registerOverlay(id: string, close: OverlayClose): () => void {
  const entry: OverlayEntry = { id, close }
  // 同 id 先移除旧的，避免 StrictMode 双挂载造成重复
  stack = stack.filter((e) => e.id !== id)
  stack.push(entry)
  let active = true
  return () => {
    if (!active) return
    active = false
    stack = stack.filter((e) => e !== entry)
  }
}

/** 关闭最上层浮层；成功返回 true（表示这次返回被浮层吃掉） */
export function closeTopOverlay(): boolean {
  const top = stack[stack.length - 1]
  if (!top) return false
  // 先出栈再调用 close：close 内部可能触发 React cleanup 的 unregister，避免重复处理
  stack = stack.filter((e) => e !== top)
  try { top.close() } catch { /* 单个浮层关闭异常不影响其余链路 */ }
  return true
}

export function overlayDepth(): number { return stack.length }
export function overlayIds(): string[] { return stack.map((e) => e.id) }
export function clearOverlays(): void { stack = [] }

/**
 * 阻断返回的守卫（WordSession 中途退出确认等）。
 * 守卫返回 true = 已接管（弹了确认框），调用方必须补回 history 层。
 */
let backGuard: (() => boolean) | null = null
export function setBackGuard(guard: (() => boolean) | null): void { backGuard = guard }
export function runBackGuard(): boolean {
  if (!backGuard) return false
  try { return backGuard() === true } catch { return false }
}
