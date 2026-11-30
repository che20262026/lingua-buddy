/**
 * [全局返回] 把浮层注册进 overlayStack，使系统返回键优先关闭浮层而非切页面。
 *
 * 两类用法：
 *   1) 有 open prop 的弹窗：useOverlayRegistration('id', open, close)
 *   2) 挂载即显示的浮层：useOverlayRegistration('id', true, close)
 *
 * 关闭函数在每次渲染都可能是新闭包，用 ref 保持最新；effect 只依赖 id/open，
 * 避免每次 render 反复注销/注册。
 */
import { useEffect, useRef } from 'react'
import { registerOverlay } from '../lib/overlayStack'

export function useOverlayRegistration(id: string, open: boolean, close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open) return
    return registerOverlay(id, () => closeRef.current())
  }, [id, open])
}
