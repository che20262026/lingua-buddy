/* ================================================================
 * 轻量滚动窗口（零依赖虚拟列表）
 * ----------------------------------------------------------------
 * 目标：列表数据可能上百条时，只渲染可视区 + 缓冲区的 DOM 节点，
 *      避免低端机上一次挂载上千节点导致掉帧/发烫。
 *
 * 两种模式：
 *  1) tail：聊天记录——只保留最近 `max` 条，永远看最新；适合追加流。
 *  2) window：可滚动长列表——按 scrollTop 计算 [start,end) 切片，
 *     用前后占位撑高度，滚动时只改 transform/opacity 相关状态。
 *
 * 契约：纯 UI 层，不碰数据/存储/XP 事件；setState 用函数式更新，
 *      滚动回调用 rAF 节流，卸载时取消，遵循 reduced-motion。
 * ================================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

/** 聊天尾部截断：返回最近 max 条 + 是否发生截断。原数组越界时不拷贝。 */
export function useTailWindow<T>(items: readonly T[], max = 100): { visible: readonly T[]; hidden: number } {
  return useMemo(() => {
    const hidden = Math.max(0, items.length - max)
    return { visible: hidden > 0 ? items.slice(hidden) : items, hidden }
  }, [items, max])
}

export interface VirtualWindowOptions {
  /** 单行高度（px），列表需等高或接近等高 */
  rowHeight?: number
  /** 视口外上下各多渲染几行 */
  overscan?: number
}

/**
 * 等高等高列表的滚动窗口。返回 { visible, start, padTop, padBottom, onScroll }。
 * visible = items.slice(start, end)，padTop/padBottom 用 margin 撑出总高度，
 * 让滚动条长度与完整列表一致。
 */
export function useVirtualWindow<T>(
  items: readonly T[],
  { rowHeight = 64, overscan = 6 }: VirtualWindowOptions = {},
) {
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(480)
  const rafRef = useRef(0)
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }, [])

  /** rAF 节流：滚动时不逐帧 setState，避免低端机抖动 */
  const onScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => setScrollTop(top))
  }, [])

  useEffect(() => {
    const el = boxRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setViewport(el.clientHeight || 480))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const { visible, start, padTop, padBottom } = useMemo(() => {
    const total = items.length
    const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
    const count = Math.ceil(viewport / rowHeight) + overscan * 2
    const end = Math.min(total, first + count)
    return {
      visible: items.slice(first, end),
      start: first,
      padTop: first * rowHeight,
      padBottom: Math.max(0, (total - end) * rowHeight),
    }
  }, [items, scrollTop, viewport, rowHeight, overscan])

  return { visible, start, padTop, padBottom, onScroll, boxRef }
}
