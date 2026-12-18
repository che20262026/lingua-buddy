/* ================================================================
 * 每日视频 · 应用内播放弹窗
 *
 * 合规与降级：
 *  1. iframe src 只允许 cultureLatestService 校验过的官方 embed 域名；
 *  2. embedUrl 为空（原作者未开放嵌入 / 权限未确认）→ 直接降级海报 + 外链；
 *  3. 4 秒内未 onLoad 或 iframe onError → 自动降级，绝不白屏；
 *  4. 不用原生 dialog 元素（jsdom 未实现 showModal），用 div + role=dialog；
 *  5. Esc 关闭 / 遮罩轻关闭 / overscroll-behavior 防滚动穿透 / 焦点落关闭按钮；
 *  6. 本组件必须挂在 animate-in 容器之外，避免 transform 破坏 fixed 定位。
 * ================================================================ */

import { useEffect, useId, useRef, useState } from 'react'
import type { CultureLatestItem } from '../lib/cultureLatest'
import { useOverlayRegistration } from '../hooks/useOverlayRegistration'
import { Icon } from './ui'

type PlayerState = 'loading' | 'playing' | 'failed'

const IFRAME_TIMEOUT_MS = 4000

const PLATFORM_LABEL: Record<CultureLatestItem['sourcePlatform'], string> = {
  ted: 'TED',
  youtube: 'YouTube',
}

export function CultureLatestPlayerModal({
  item, onClose,
}: {
  item: CultureLatestItem
  onClose: () => void
}) {
  useOverlayRegistration('culture-latest-player', true, onClose)
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)
  const timerRef = useRef<number | undefined>(undefined)
  const [state, setState] = useState<PlayerState>(item.embedUrl ? 'loading' : 'failed')

  useEffect(() => {
    const id = window.setTimeout(() => closeRef.current?.focus(), 60)
    return () => window.clearTimeout(id)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (!item.embedUrl) return
    timerRef.current = window.setTimeout(() => {
      setState((s) => (s === 'loading' ? 'failed' : s))
    }, IFRAME_TIMEOUT_MS)
    return () => { if (timerRef.current) window.clearTimeout(timerRef.current) }
  }, [item.embedUrl, item.id])

  const onIframeLoad = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    setState('playing')
  }
  const failToFallback = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    setState('failed')
  }
  const openOfficialPage = () => {
    try { window.open(item.watchUrl, '_blank', 'noopener,noreferrer') } catch { /* 弹窗被拦截时保持当前弹窗 */ }
  }

  return (
    <div className="dlg-backdrop fixed inset-0 z-[90] flex items-end justify-center bg-ink/45 px-0 backdrop-blur-sm sm:items-center sm:px-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId}
        data-testid="culture-latest-player-modal"
        className="dlg-panel flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-float sm:rounded-3xl">

        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-brand-50 px-4 py-3.5">
          <div className="min-w-0">
            <p id={titleId} className="en-text truncate text-[15px] font-black text-ink">{item.title}</p>
            <p className="mt-0.5 text-[11px] text-muted">
              {PLATFORM_LABEL[item.sourcePlatform]} · {item.publishDate.slice(0, 10)}
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="关闭视频播放器"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-100 text-muted transition hover:bg-slate-200">
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5">
          <div data-testid="culture-latest-player-frame" data-player-state={state}>
            {state === 'failed' && (
              <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-brand-500 to-brand-800">
                {item.cover && (
                  <img src={item.cover} alt="" referrerPolicy="no-referrer"
                    className="absolute inset-0 h-full w-full object-cover" />
                )}
                <div className="absolute inset-0 bg-ink/60" />
                <div className="relative z-[1] flex flex-col items-center gap-2 px-4 text-center text-white">
                  <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/20">
                    <Icon name="play" size={22} />
                  </span>
                  <p className="text-[13px] font-bold leading-relaxed">当前视频无法在应用内嵌入播放</p>
                  <button type="button" onClick={openOfficialPage}
                    data-testid="culture-latest-fallback-link"
                    className="min-h-[44px] rounded-lg bg-white/90 px-3 py-1.5 text-[12px] font-bold text-brand-600 transition active:scale-95">
                    在浏览器中打开原网页 <Icon name="right" size={13} className="inline" />
                  </button>
                </div>
              </div>
            )}
            {(state === 'loading' || state === 'playing') && (
              <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-ink">
                {state === 'loading' && (
                  <div className="absolute inset-0 z-[1] flex items-center justify-center bg-ink/70 text-[12px] font-bold text-white">
                    视频加载中…
                  </div>
                )}
                <iframe
                  data-testid="culture-latest-iframe"
                  src={item.embedUrl}
                  title={item.title}
                  className="h-full w-full"
                  allow="accelerometer; autoplay; encrypted-media; fullscreen; picture-in-picture; web-share"
                  allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin"
                  onLoad={onIframeLoad}
                  onError={failToFallback}
                />
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-brand-50/50 p-3.5">
            <p className="text-[11px] leading-relaxed text-ink">{item.attribution}</p>
            <p className="mt-1 text-[10px] leading-relaxed text-muted">{item.licenseNote}</p>
          </div>
          <p className="text-[10px] leading-relaxed text-muted">
            本板块只使用平台官方嵌入播放器，不下载或转存任何视频文件；嵌入权限由原作者决定。
          </p>
        </div>
      </div>
    </div>
  )
}
