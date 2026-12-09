/**
 * 大肥鱼 TTS 前端通道
 * ------------------------------------------------------------------
 * 浏览器只认自家 /.netlify/functions/tts：拿回 base64 音频后转 Blob 播放。
 * 任何失败（网络 / 限流 / 上游挂了 / 自动播放被拦截）都返回结构化原因，
 * 由调用方降级到 useFatFishVoice 的浏览器原生朗读，绝不打断聊天。
 *
 * 不新增 localStorage 键、不碰 XP、不写任何学习记录。
 */

import { DEFAULT_TTS_VOICE, isTtsVoiceId } from '../lib/ttsCatalog'

export const TTS_ENDPOINT = '/.netlify/functions/tts'
const TTS_TIMEOUT_MS = 12_000

export interface TtsVoiceParams {
  voice: string
  /** 相对百分比：0 = 原速；由角色 rate 0.7–1.2 换算而来 */
  rate: number
  /** 相对 Hz：0 = 原调 */
  pitch: number
}

export type TtsFailureReason = 'invalid' | 'rate-limited' | 'unavailable' | 'aborted' | 'muted'
export interface TtsFailure {
  reason: TtsFailureReason
  detail?: string
}
export type TtsResult =
  | { ok: true; blob: Blob; voice: string; cached: boolean }
  | { ok: false; failure: TtsFailure }

export interface TtsPlayOptions extends TtsVoiceParams {
  text: string
  muted?: boolean
  signal?: AbortSignal
  onEnd?: () => void
  onError?: (failure: TtsFailure) => void
}

export interface TtsPlayHandle {
  stop: () => void
}

interface ActiveAudio {
  audio: HTMLAudioElement
  url: string
  onEnd?: () => void
  onError?: (failure: TtsFailure) => void
}
let active: ActiveAudio | null = null

/** 把上游的 base64 分块解码，避免大字符串 spread 爆栈 */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = (b64 || '').replace(/\s/g, '')
  if (typeof atob === 'function') {
    const raw = atob(clean)
    const out = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
    return out
  }
  const bytes = Buffer.from(clean, 'base64')
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function classify(status: number, payload: Record<string, unknown>): TtsFailure {
  if (status === 429) return { reason: 'rate-limited', detail: typeof payload.error === 'string' ? payload.error : undefined }
  if (status >= 400 && status < 500) return { reason: 'invalid', detail: typeof payload.error === 'string' ? payload.error : undefined }
  return { reason: 'unavailable', detail: typeof payload.error === 'string' ? payload.error : undefined }
}

/** 只请求、不播放：冒烟可单独断言请求契约 */
export async function synthesizeSpeech(
  text: string,
  params: Partial<TtsVoiceParams> = {},
  signal?: AbortSignal,
): Promise<TtsResult> {
  const clean = (text || '').trim()
  if (!clean) return { ok: false, failure: { reason: 'invalid', detail: '没有可朗读的文字' } }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TTS_TIMEOUT_MS)
  const onExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }
  try {
    const voice = isTtsVoiceId(params.voice) ? params.voice : DEFAULT_TTS_VOICE
    const res = await fetch(TTS_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({
        text: clean,
        voice,
        rate: Number.isFinite(params.rate) ? params.rate : 0,
        pitch: Number.isFinite(params.pitch) ? params.pitch : 0,
      }),
      signal: controller.signal,
    })
    let payload: Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(await res.text()) as Record<string, unknown>
      if (parsed && typeof parsed === 'object') payload = parsed
    } catch { /* 上游没回 JSON，按状态码分类 */ }
    if (!res.ok) return { ok: false, failure: classify(res.status, payload) }
    if (payload.ok !== true || typeof payload.audio !== 'string') {
      return { ok: false, failure: { reason: 'unavailable', detail: typeof payload.error === 'string' ? payload.error : undefined } }
    }
    const bytes = base64ToBytes(payload.audio)
    if (!bytes.length) return { ok: false, failure: { reason: 'unavailable', detail: '音频为空' } }
    return {
      ok: true,
      blob: new Blob([bytes as BlobPart], { type: 'audio/mpeg' }),
      voice,
      cached: payload.cached === true,
    }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return { ok: false, failure: { reason: 'aborted' } }
    return { ok: false, failure: { reason: 'unavailable' } }
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }
}

/** 立即停止当前音频并释放 object URL；切角色 / 开麦 / 卸载时调用 */
export function stopTtsAudio(): void {
  if (!active) return
  const { audio, url } = active
  active = null
  try { audio.pause() } catch { /* noop */ }
  try { audio.src = '' } catch { /* noop */ }
  try { URL.revokeObjectURL(url) } catch { /* noop */ }
}

/** 请求 + 播放一条；静音时不发请求，直接给 muted 结果让调用方走原生兜底或跳过 */
export async function playTts(options: TtsPlayOptions): Promise<TtsPlayHandle | null> {
  if (options.muted) {
    options.onError?.({ reason: 'muted' })
    return null
  }
  stopTtsAudio()
  const result = await synthesizeSpeech(options.text, options, options.signal)
  if (!result.ok) {
    options.onError?.(result.failure)
    return null
  }
  const url = URL.createObjectURL(result.blob)
  const audio = new Audio(url)
  const entry: ActiveAudio = { audio, url, onEnd: options.onEnd, onError: options.onError }
  active = entry
  audio.onended = () => {
    if (active !== entry) return
    active = null
    try { URL.revokeObjectURL(url) } catch { /* noop */ }
    entry.onEnd?.()
  }
  audio.onerror = () => {
    if (active !== entry) return
    active = null
    try { URL.revokeObjectURL(url) } catch { /* noop */ }
    entry.onError?.({ reason: 'unavailable', detail: '浏览器无法播放这段音频' })
  }
  try {
    await audio.play()
  } catch {
    if (active === entry) {
      active = null
      try { URL.revokeObjectURL(url) } catch { /* noop */ }
    }
    /* 自动播放被拦截：不弹窗，重播按钮（用户手势）仍可再试 */
    options.onError?.({ reason: 'invalid', detail: '浏览器拦截了自动播放，点重播即可' })
    return null
  }
  return { stop: stopTtsAudio }
}
