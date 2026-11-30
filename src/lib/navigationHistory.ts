/**
 * [全局返回] 应用内返回 / 系统返回键统一桥接层。
 *
 * 背景：项目是纯 state 机（view + params），没有 URL 路由。浏览器/手机物理返回键
 * 之前会直接退出网页。这里用 history.state 作为「唯一真相」：
 *   - 进入子页面 → pushState（压一层）
 *   - 切换底部 7 个 tab → go(-depth) 折叠回基线，再 replaceState 成新根（不堆叠）
 *   - popstate → 由 useAppBack 读 state 直接 setView，不再 push
 *
 * 铁律：
 *   1. 不新增 localStorage 键；历史全部在内存 + history.state。
 *   2. 不引入 react-router；URL 永远不变（pushState 第三参为空）。
 *   3. history 后端可注入替身（jsdom / 冒烟直测），方法全不抛错。
 */

import type { View } from '../types'

/** history.state 里我们自己的标记（避免和其他库的 state 混淆） */
export const APP_STATE_KEY = '__linguaApp'
/** 双击退出窗口（ms） */
export const EXIT_TAP_WINDOW_MS = 2500

export interface NavEntry {
  view: View
  params: Record<string, unknown>
  depth: number
}

/** 底部 7 项 + 三个别名（成长/成就/旧进度）都算「根」，返回即退出候选 */
export const ROOT_VIEWS: ReadonlySet<View> = new Set<View>([
  'home', 'library', 'cultureHub', 'wordLab', 'review', 'growth', 'settings',
  'progress', 'achievements',
])

/** 子页面 → 上一级（静态兜底；带参数的特例走 parentViewOf） */
export const PARENT_VIEW: Readonly<Record<string, View>> = {
  analysis: 'home',
  scenario: 'analysis',
  dialogue: 'scenario',
  report: 'review',          // [明确要求] 报告页返回回复习队列，而不是首页
  bookDetail: 'library',
  reader: 'bookDetail',
  seminar: 'reader',
  readingProgress: 'reader',
  watch: 'cultureHub',
  postWatch: 'watch',
  cultureReview: 'cultureHub',
  deckPicker: 'wordLab',
  wordSession: 'wordLab',
  errorBook: 'wordLab',
  chinaTrack: 'home',
  chinaUnit: 'chinaTrack',
  freeTalk: 'home',
  query: 'home',
}

/** history 后端最小接口（window.history 直接满足） */
export interface HistoryLike {
  state: unknown
  length: number
  pushState: (state: unknown, title: string, url?: string | null) => void
  replaceState: (state: unknown, title: string, url?: string | null) => void
  back: () => void
  go: (delta: number) => void
}

/** 可注入替身：冒烟里用内存 history 直测，不依赖 jsdom 的异步导航 */
let backend: HistoryLike | null = null
export function setHistoryBackend(next: HistoryLike | null): void {
  backend = next
}
export function getHistoryBackend(): HistoryLike | null {
  if (backend) return backend
  if (typeof window !== 'undefined' && window.history) return window.history as unknown as HistoryLike
  return null
}

/** 构造我们自己的 state（URL 恒为空，绝不产生真实路由） */
export function markEntry(view: View, params: Record<string, unknown>, depth: number): NavEntry & Record<string, unknown> {
  return { [APP_STATE_KEY]: true, view, params: params || {}, depth }
}

/** 从任意 state 安全读出应用条目；非 ours 返回 null */
export function entryOf(state: unknown): NavEntry | null {
  if (!state || typeof state !== 'object') return null
  const s = state as Record<string, unknown>
  if (s[APP_STATE_KEY] !== true || typeof s.view !== 'string') return null
  return {
    view: s.view as View,
    params: (s.params && typeof s.params === 'object' ? s.params : {}) as Record<string, unknown>,
    depth: typeof s.depth === 'number' ? s.depth : 0,
  }
}

export function isRootView(view: View): boolean {
  return ROOT_VIEWS.has(view)
}

/** 子页面上一级；review 模式的 wordSession 回复习页 */
export function parentViewOf(view: View, params: Record<string, unknown> = {}): View {
  if (view === 'wordSession') return params.returnTo === 'review' ? 'review' : 'wordLab'
  return PARENT_VIEW[view] ?? 'home'
}

/**
 * 进入视图时的 history 操作：
 *   - 根视图：depth===0 直接 replaceState；depth>0 先 go(-depth) 折叠，由 popstate 应用 pendingRoot
 *   - 子页面：pushState 压一层
 * 返回本次是否产生了待异步应用的根折叠。
 */
let pendingRoot: { view: View; params: Record<string, unknown> } | null = null
export function enterView(view: View, params: Record<string, unknown> = {}): boolean {
  const h = getHistoryBackend()
  if (!h || typeof h.replaceState !== 'function') return false
  const current = entryOf(h.state)
  const depth = current?.depth ?? 0
  if (isRootView(view)) {
    // 先同步把当前条目替换成新根并立即生效（view 由 store 直接 set），
    // 再异步 go(-depth) 折叠掉之前压的子页历史。
    // 关键：不设置 pendingRoot —— jsdom / 部分浏览器下 go() 可能不触发 popstate，
    // 残留的 pending 会吞掉下一次正常返回（真实踩坑）。
    safeReplace(h, markEntry(view, params, 0))
    pendingRoot = null
    return false
  }
  pendingRoot = null
  safePush(h, markEntry(view, params, depth + 1))
  return false
}

/** popstate 时取出挂起的根切换（由 hook 调用） */
export function takePendingRoot(): { view: View; params: Record<string, unknown> } | null {
  const p = pendingRoot
  pendingRoot = null
  return p
}

/** 恢复因「弹窗/确认框吃掉返回键」而被浏览器退掉的那一层 */
export function restoreEntry(view: View, params: Record<string, unknown>, depth: number): void {
  const h = getHistoryBackend()
  if (!h) return
  safePush(h, markEntry(view, params, depth))
}

/** 在基线处补回一条 state（首页返回提示后，保证下次还能再提示而不是直接退出） */
export function restoreRoot(view: View, params: Record<string, unknown>): void {
  const h = getHistoryBackend()
  if (!h) return
  safeReplace(h, markEntry(view, params, 0))
}

/** 首次挂载建立基线（StrictMode 双调用幂等：已有 ours state 就不动） */
export function ensureBaseline(view: View, params: Record<string, unknown> = {}): void {
  const h = getHistoryBackend()
  if (!h) return
  if (entryOf(h.state)) return
  safeReplace(h, markEntry(view, params, 0))
}

/* ---------------- 双击退出（纯模块级状态，不落盘） ---------------- */
/** 用 -Infinity 而非 0：保证任何时间戳下「第一次」返回都判为 false（含测试注入的小时间戳） */
let lastExitTap = Number.NEGATIVE_INFINITY
/** 返回 true 表示在窗口内第二次点击 → 执行退出（PWA 只提示不强制关闭） */
export function tapExit(now = Date.now()): boolean {
  const inWindow = now - lastExitTap < EXIT_TAP_WINDOW_MS
  lastExitTap = now
  return inWindow
}
export function resetExitTap(): void { lastExitTap = Number.NEGATIVE_INFINITY }

/* ---------------- 内部安全包装 ---------------- */
function safePush(h: HistoryLike, state: unknown): void {
  try { h.pushState(state, '') } catch { /* 隐私模式 / 测试替身：静默降级，state 机照常工作 */ }
}
function safeReplace(h: HistoryLike, state: unknown): void {
  try { h.replaceState(state, '') } catch { /* 同上 */ }
}
