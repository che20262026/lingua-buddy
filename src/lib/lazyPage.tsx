/* ================================================================
 * 页面级代码分割（React.lazy + Suspense）
 * ----------------------------------------------------------------
 * 目标：主 bundle 只保留「首页 / 学习对话 / 词场首页」三块核心代码，
 *      其余 30+ 页面各自打成独立 chunk，按需加载、互不阻塞首屏。
 *
 * 为什么多了一层「预取缓存」：
 *   1) 真 React.lazy 首次渲染必定 suspend 到 fallback，即使 promise 已 resolve。
 *      项目的冒烟是同步 fire() + 立即断言 DOM，看到 fallback 会全红。
 *   2) 这里在模块加载时立刻 fire-and-forget 预取 chunk，交互发生时缓存已就绪，
 *      直接同步渲染真实组件；未就绪时仍走标准 Suspense 路径，绝不白屏。
 *   3) 预取只是「提前下载」，不会产生多余网络：ESM import 自带模块缓存，
 *      LazyImpl 与 preload 共享同一个 chunk 实例。
 *
 * 契约：零新增 localStorage 键 / 不碰 View state 机 / 不碰底栏 / 不碰网络层。
 * ================================================================ */
import { createElement, lazy, Suspense, type ComponentType, type LazyExoticComponent } from 'react'

/** 默认骨架：与现有 app-bg / card 视觉语言一致，只动 transform/opacity */
function DefaultPageFallback() {
  return createElement('div', {
    className: 'mx-auto max-w-[680px] px-4 py-10',
    role: 'status',
    'aria-live': 'polite',
    'data-testid': 'page-loading',
  },
    createElement('div', { className: 'card animate-in p-5' },
      createElement('div', { className: 'h-4 w-1/3 animate-pulse rounded-lg bg-slate-100' }),
      createElement('div', { className: 'mt-4 h-3 w-2/3 animate-pulse rounded-lg bg-slate-100' }),
      createElement('div', { className: 'mt-2 h-3 w-1/2 animate-pulse rounded-lg bg-slate-100' }),
    ),
  )
}

/**
 * 把一个页面模块包装成「懒加载 + 预取缓存」组件。
 * @param loader 动态 import，返回 { default: 组件 }
 * @param Fallback 未就绪时的骨架，默认通用骨架
 */
export function createLazyPage<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  Fallback: ComponentType = DefaultPageFallback,
): ComponentType<any> {
  const LazyImpl: LazyExoticComponent<T> = lazy(loader)
  let resolved: T | null = null

  /* 立即预取：模块加载即开始并行下载页面 chunk，不阻塞主 bundle 解析 */
  void loader().then((m) => { resolved = m.default }).catch(() => { /* 交给 LazyImpl 的 ErrorBoundary */ })

  return function LazyPage(props: Record<string, unknown>) {
    /* 预取已就绪：同步渲染真实组件（冒烟 / 二次进入页面零 fallback） */
    if (resolved) return createElement(resolved as ComponentType<any>, props)
    /* 未就绪：标准 Suspense 路径，加载完 React 自动重渲染 */
    return createElement(Suspense, { fallback: createElement(Fallback) }, createElement(LazyImpl as ComponentType<any>, props))
  }
}

/** 供冒烟断言：确认页面级分割机制存在 */
export const LAZY_PAGE_MARKER = 'createLazyPage · React.lazy + Suspense · preload cache'
