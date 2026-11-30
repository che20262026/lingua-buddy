/**
 * [全局返回] 应用内返回 + 系统/浏览器返回键统一拦截。
 *
 * 纯 state 机，不引入 react-router：
 *   - App 挂载 → ensureBaseline() 建立 history 基线
 *   - navigate → enterView() 决定 push / 折叠
 *   - popstate → 弹窗守卫优先 → view 回退 → 首页双击提示
 *
 * 关键：浏览器已经退了一层，弹窗/确认吃掉这次返回时必须 restoreEntry 补回，
 * 否则下次返回会直接退出页面。
 */
import { useCallback, useEffect, useRef } from 'react'
import type { NavParams } from '../store/useAppStore'
import type { View } from '../types'
import {
  ensureBaseline, enterView, entryOf, getHistoryBackend, isRootView,
  markEntry, restoreEntry, restoreRoot, takePendingRoot, tapExit,
} from '../lib/navigationHistory'

/**
 * 特殊返回目标：这些页面「返回」不是回到 history 里的上一页，而是折叠到指定根视图。
 * - report → review（明确要求：报告页返回回复习队列，不是对话/首页）
 */
const SPECIAL_BACK: Partial<Record<View, View>> = { report: 'review' }
import { closeTopOverlay, runBackGuard } from '../lib/overlayStack'

export interface UseAppBackOptions {
  view: View
  params: NavParams
  /** 静默切换 view（不再写 history）——由 store 提供 */
  applyView: (view: View, params: NavParams) => void
  /** 轻量提示（首页双击退出） */
  notify: (message: string) => void
  onNavigate?: ((view: View, params: NavParams) => void) | null
}

export function useAppBack({ view, params, applyView, notify }: UseAppBackOptions) {
  // 用 ref 持有最新 view/params，避免 popstate 监听闭包拿到旧值（StrictMode 双挂载安全）
  const currentRef = useRef({ view, params })
  currentRef.current = { view, params }
  const applyingRef = useRef(false)
  /** goTo 在 back 之后声明，用 ref 转发避免 TDZ */
  const goToRef = useRef<(next: View, nextParams?: NavParams) => void>(() => {})

  /** 应用内返回按钮 / 系统返回键共用的处理体 */
  const back = useCallback(() => {
    const cur = currentRef.current
    const h = getHistoryBackend()

    // 1) 阻断守卫（WordSession 中途退出确认）
    if (runBackGuard()) {
      if (h) {
        const entry = entryOf(h.state)
        restoreEntry(cur.view, cur.params as unknown as Record<string, unknown>, entry?.depth ?? 0)
      }
      return
    }

    // 2) 浮层优先：关最上层，不改 view，补回被退掉的 history 层
    if (closeTopOverlay()) {
      if (h) {
        const entry = entryOf(h.state)
        restoreEntry(cur.view, cur.params as unknown as Record<string, unknown>, entry?.depth ?? 0)
      }
      return
    }

    // 3) 已经在根视图 → 双击退出提示（PWA 不强制关闭，用户已确认接受）
    if (isRootView(cur.view)) {
      if (h) restoreRoot(cur.view, cur.params as unknown as Record<string, unknown>)
      if (tapExit()) notify('再按一次返回键即可退出 · 学习数据已保存在本机')
      else notify('已在首页，再按一次返回键退出')
      return
    }

    // 4) 特殊返回目标（report → review）：折叠历史并直达，不走浏览器 back
    const special = SPECIAL_BACK[cur.view]
    if (special) {
      goToRef.current(special, {})
      return
    }

    // 5) 子页面 → 交给 popstate：主动 back，由监听器统一 apply
    if (h && typeof h.back === 'function') {
      applyingRef.current = false
      h.back()
    }
  }, [notify])

  /** 跳到指定目标（如 report → review），等价于应用内 navigate，但走同一套 history 折叠 */
  const goTo = useCallback((next: View, nextParams: NavParams = {}) => {
    const folded = enterView(next, nextParams as Record<string, unknown>)
    if (!folded) applyView(next, nextParams)
  }, [applyView])
  goToRef.current = goTo

  // 首次挂载：建立基线 + 安装 popstate
  useEffect(() => {
    ensureBaseline(currentRef.current.view, currentRef.current.params as Record<string, unknown>)
    const onPop = (ev?: PopStateEvent) => {
      // 兼容旧折叠遗留的 pendingRoot（当前实现已不再设置，保留防御）
      const pending = takePendingRoot()
      if (pending) {
        const h = getHistoryBackend()
        if (h) {
          try { h.replaceState(markEntry(pending.view, pending.params, 0), '') } catch { /* 静默 */ }
        }
        applyingRef.current = true
        applyView(pending.view, pending.params as NavParams)
        applyingRef.current = false
        return
      }

      // 浏览器/系统返回已触发，当前 state 就是目标条目
      const h = getHistoryBackend()
      const entry = entryOf(ev?.state ?? h?.state)
      const cur = currentRef.current

      // 守卫 / 浮层在 popstate 里同样优先（用户直接按物理键路径）
      if (runBackGuard() || closeTopOverlay()) {
        if (h) restoreEntry(cur.view, cur.params as unknown as Record<string, unknown>, entry?.depth ?? 0)
        return
      }

      if (!entry) {
        // 退到了我们建立的基线之前：补回根 state + 双击提示
        if (h) restoreRoot(cur.view, cur.params as unknown as Record<string, unknown>)
        if (tapExit()) notify('再按一次返回键即可退出 · 学习数据已保存在本机')
        else notify('已在首页，再按一次返回键退出')
        return
      }

      // 根视图防回跳：tab 切换 replaceState 后历史里可能残留旧子页条目，
      // 用户在根 tab 按返回不该被弹回旧子页；忽略并补回根 state。
      if (isRootView(cur.view) && !isRootView(entry.view)) {
        if (h) restoreRoot(cur.view, cur.params as unknown as Record<string, unknown>)
        return
      }

      applyingRef.current = true
      applyView(entry.view, entry.params as NavParams)
      applyingRef.current = false
    }
    window.addEventListener('popstate', onPop as EventListener)
    return () => window.removeEventListener('popstate', onPop)
  }, [applyView, notify])

  return { back, goTo }
}
