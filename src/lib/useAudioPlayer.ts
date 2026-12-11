/**
 * [CET 真题] 轻量本地音频播放器 Hook
 * ---------------------------------------------------------------
 * 只封装浏览器原生 <audio> 的播放/暂停/进度/倍速，零依赖、零文件选择：
 * - 音源唯一来自 IndexedDB 的听力 Blob（按 audioId 取回 → URL.createObjectURL），
 *   由真题包下载服务静默落库，移动端不需要也不能访问本地文件系统。
 * - 卸载 / 换源时 pause + removeAttribute('src') + load() 彻底释放 blob，
 *   避免切套题后仍占着解码器与内存。
 * - jsdom 冒烟里 HTMLMediaElement.play() 是 not-implemented，全部媒体调用
 *   走安全包装：失败只落到 error 状态，绝不抛出打断 UI。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export const CET_PLAYBACK_RATES = [0.8, 1, 1.25] as const
export type CETPlaybackRate = typeof CET_PLAYBACK_RATES[number]

export interface AudioPlayerState {
  /** 当前是否有可用音源 */
  ready: boolean
  playing: boolean
  /** 秒；html 元素未实现时为 0 */
  currentTime: number
  /** 秒；元数据未加载时为 0 */
  duration: number
  rate: CETPlaybackRate
  /** 友好错误文案，空串表示正常 */
  error: string
}

const EMPTY: AudioPlayerState = {
  ready: false, playing: false, currentTime: 0, duration: 0, rate: 1, error: '',
}

/** 把秒数格式化成 m:ss；NaN / 负数收敛成 0:00 */
export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function useAudioPlayer() {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const objectUrlRef = useRef<string>('')
  const [state, setState] = useState<AudioPlayerState>(EMPTY)

  const element = useCallback((): HTMLAudioElement | null => {
    if (audioRef.current) return audioRef.current
    if (typeof Audio === 'undefined') return null
    try {
      const el = new Audio()
      el.preload = 'metadata'
      audioRef.current = el
      return el
    } catch { return null }
  }, [])

  /** 彻底释放：暂停 → 摘 src → load() 触发解码器回收 → revoke blob URL */
  const release = useCallback(() => {
    const el = audioRef.current
    if (el) {
      try { el.pause() } catch { /* jsdom / 未就绪 */ }
      try { el.removeAttribute('src'); el.load() } catch { /* 同上 */ }
    }
    if (objectUrlRef.current && typeof URL !== 'undefined' && URL.revokeObjectURL) {
      try { URL.revokeObjectURL(objectUrlRef.current) } catch { /* 已回收 */ }
      objectUrlRef.current = ''
    }
    setState(EMPTY)
  }, [])

  /** 换源：先释放旧的，再挂新 src；src 为空等价 release */
  const load = useCallback((src: string) => {
    release()
    if (!src) return
    const el = element()
    if (!el) { setState((s) => ({ ...s, error: '当前浏览器不支持音频播放。' })); return }
    objectUrlRef.current = src.startsWith('blob:') ? src : ''
    el.src = src
    el.playbackRate = state.rate
    try { el.load() } catch { /* 元数据加载失败由 onError 兜底 */ }
    setState((s) => ({ ...EMPTY, rate: s.rate, ready: true }))
  }, [element, release, state.rate])

  /** 从 IndexedDB 取出的 Blob → 对象 URL；换源/卸载时由 release() 统一 revoke */
  const loadBlob = useCallback((blob: Blob, mimeType?: string) => {
    if (typeof URL === 'undefined' || !URL.createObjectURL) {
      setState((s) => ({ ...s, error: '当前浏览器无法读取本地音频。' }))
      return
    }
    let url = ''
    try {
      const typed = mimeType && blob.type !== mimeType ? new Blob([blob], { type: mimeType }) : blob
      url = URL.createObjectURL(typed)
    } catch {
      setState((s) => ({ ...s, error: '本地音频读取失败，请重新下载真题包。' }))
      return
    }
    load(url)
  }, [load])

  const syncTime = useCallback(() => {
    const el = audioRef.current
    if (!el) return
    setState((s) => ({ ...s, currentTime: Number(el.currentTime) || 0 }))
  }, [])

  const play = useCallback(async () => {
    const el = element()
    if (!el || !el.src) { setState((s) => ({ ...s, error: '请先加载音频。' })); return }
    try {
      await el.play()
      setState((s) => ({ ...s, playing: true, error: '' }))
    } catch {
      /* jsdom 的 not-implemented、或用户手势未就绪：明确提示但不崩 */
      setState((s) => ({ ...s, playing: false, error: '音频播放失败，请点播放重试。' }))
    }
  }, [element])

  const pause = useCallback(() => {
    const el = audioRef.current
    if (el) { try { el.pause() } catch { /* 忽略 */ } }
    setState((s) => ({ ...s, playing: false }))
  }, [])

  const toggle = useCallback(() => {
    if (state.playing) pause()
    else void play()
  }, [state.playing, pause, play])

  const seek = useCallback((ratio: number) => {
    const el = audioRef.current
    if (!el || !el.duration || !Number.isFinite(el.duration)) return
    const clamped = Math.max(0, Math.min(1, ratio))
    try { el.currentTime = el.duration * clamped } catch { /* 忽略 */ }
    syncTime()
  }, [syncTime])

  const setRate = useCallback((rate: CETPlaybackRate) => {
    const el = audioRef.current
    if (el) { try { el.playbackRate = rate } catch { /* 忽略 */ } }
    setState((s) => ({ ...s, rate }))
  }, [])

  /** 事件监听只挂一次，回调走 ref 状态，卸载时逐一摘掉 */
  useEffect(() => {
    const el = element()
    if (!el) return
    const onTime = () => syncTime()
    const onMeta = () => setState((s) => ({ ...s, duration: Number(el.duration) || 0, error: '' }))
    const onEnd = () => setState((s) => ({ ...s, playing: false }))
    const onPlay = () => setState((s) => ({ ...s, playing: true, error: '' }))
    const onPause = () => setState((s) => ({ ...s, playing: false }))
    const onErr = () => setState((s) => ({ ...s, playing: false, error: '音频缺失，请重新下载真题包。' }))
    el.addEventListener('timeupdate', onTime)
    el.addEventListener('loadedmetadata', onMeta)
    el.addEventListener('ended', onEnd)
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    el.addEventListener('error', onErr)
    return () => {
      el.removeEventListener('timeupdate', onTime)
      el.removeEventListener('loadedmetadata', onMeta)
      el.removeEventListener('ended', onEnd)
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('error', onErr)
      try { el.pause() } catch { /* 忽略 */ }
      try { el.removeAttribute('src'); el.load() } catch { /* 忽略 */ }
      if (objectUrlRef.current && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        try { URL.revokeObjectURL(objectUrlRef.current) } catch { /* 已回收 */ }
        objectUrlRef.current = ''
      }
      audioRef.current = null
    }
  }, [element, syncTime])

  return { state, load, loadBlob, play, pause, toggle, seek, setRate, release }
}
