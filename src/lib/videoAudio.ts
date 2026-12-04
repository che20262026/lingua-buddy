/* ================================================================
 * 视频 → 音轨（零依赖）
 * ------------------------------------------------------------------
 * 服务端 ASR 只认 16-bit PCM WAV / Ogg Opus，不能直接吃视频容器；
 * decodeAudioData 对 mp4/mov 同样不可靠。这里用浏览器原生能力：
 *   <video> (静音播放) → createMediaElementSource → ScriptProcessorNode
 *   → 收集 Float32 PCM → 重采样 16kHz 单声道 → pcmToWav()
 *
 * 硬约束：输入 ≤15MB、时长 ≤120 秒。输出 16kHz/16bit 单声道，
 * 120 秒约 3.84MB，稳过服务端 8MiB 上限。
 * 全程不下载、不上传原始视频到任何第三方；只把抽出的 WAV 送自家 ASR。
 * ================================================================ */

import { pcmToWav } from './speech'

export const MAX_VIDEO_BYTES = 15 * 1024 * 1024
export const MAX_VIDEO_DURATION_MS = 120_000
export const EXTRACT_TARGET_RATE = 16000

export const VIDEO_EXT = /\.(mp4|mov|m4v|webm|ogv|ogg)$/i

export type VideoExtractReason =
  | 'not-video' | 'too-large' | 'too-long' | 'unsupported'
  | 'aborted' | 'timeout' | 'decode-failed'

export type VideoExtractResult =
  | { ok: true; wav: Blob; durationMs: number }
  | { ok: false; reason: VideoExtractReason; detail?: string }

export interface ExtractOptions {
  signal?: AbortSignal
  onProgress?: (percent: number) => void
}

/** 判断是否视频文件：扩展名或 MIME 任一命中即可 */
export function isVideoFile(file: Pick<File, 'name' | 'type'>): boolean {
  return VIDEO_EXT.test(file.name) || /^video\//i.test(file.type || '')
}

/** 上传前静态校验：类型 / 大小。时长要等 metadata 加载后才能判。 */
export function validateVideoFile(file: Pick<File, 'name' | 'type' | 'size'>): VideoExtractResult | null {
  if (!isVideoFile(file)) return { ok: false, reason: 'not-video', detail: '请选择音视频文件' }
  if (file.size > MAX_VIDEO_BYTES) {
    return { ok: false, reason: 'too-large', detail: '视频超过 15 MB，请压缩或截取片段后重试' }
  }
  return null
}

/** 线性插值重采样：Float32 → 16kHz Int16 单声道（纯函数，冒烟可直测） */
export function resampleToPcm16(source: Float32Array, sourceRate: number, targetRate = EXTRACT_TARGET_RATE): Int16Array {
  if (!(sourceRate > 0) || !(targetRate > 0) || source.length === 0) return new Int16Array(0)
  const ratio = sourceRate / targetRate
  const outFrames = Math.max(1, Math.floor(source.length / ratio))
  const out = new Int16Array(outFrames)
  for (let i = 0; i < outFrames; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const frac = pos - i0
    const a = source[i0] || 0
    const b = source[Math.min(source.length - 1, i0 + 1)] || 0
    const v = a + (b - a) * frac
    out[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)))
  }
  return out
}

/** 等待 video 事件；abort / timeout 都能干净退出 */
function waitFor(video: HTMLVideoElement, event: string, signal?: AbortSignal, timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('timeout')) }, timeoutMs)
    const onDone = () => { cleanup(); resolve() }
    const onAbort = () => { cleanup(); reject(new Error('aborted')) }
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener(event, onDone)
      video.removeEventListener('error', onFail)
      signal?.removeEventListener('abort', onAbort)
    }
    const onFail = () => { cleanup(); reject(new Error('decode-failed')) }
    video.addEventListener(event, onDone, { once: true })
    video.addEventListener('error', onFail, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 从视频里抽出音轨并转成 WAV。失败一律返回结构化原因，不抛异常打断 UI。
 * onProgress 回调基于视频播放进度，让「正在提取音轨」不是死等。
 */
export async function extractAudioFromVideo(file: File, opts: ExtractOptions = {}): Promise<VideoExtractResult> {
  const bad = validateVideoFile(file)
  if (bad) return bad
  if (opts.signal?.aborted) return { ok: false, reason: 'aborted' }

  const Ctx = (window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }).AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx || typeof document === 'undefined') {
    return { ok: false, reason: 'unsupported', detail: '当前浏览器不支持视频音轨提取，请上传音频文件' }
  }

  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.playsInline = true
  video.setAttribute('playsinline', '')
  const objectUrl = URL.createObjectURL(file)
  video.src = objectUrl

  let ctx: AudioContext | null = null
  let source: MediaElementAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null
  let silent: GainNode | null = null
  const chunks: Float32Array[] = []
  let progressTimer = 0
  let watchTimer = 0
  let aborted = false
  const onAbort = () => { aborted = true }

  try {
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    // metadata 阶段就能拿到真实时长，超 120 秒立刻拒绝，不浪费流量
    await waitFor(video, 'loadedmetadata', opts.signal)
    if (aborted || opts.signal?.aborted) return { ok: false, reason: 'aborted' }
    const durationMs = Number.isFinite(video.duration) ? video.duration * 1000 : 0
    if (durationMs > MAX_VIDEO_DURATION_MS + 1000) {
      return { ok: false, reason: 'too-long', detail: '视频超过 2 分钟，请截取片段后重试' }
    }

    ctx = new Ctx()
    source = ctx.createMediaElementSource(video)
    processor = ctx.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (e) => {
      if (aborted || opts.signal?.aborted) return
      // 复制一份：inputBuffer 会复用，直接持有引用会拿到错的数据
      chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))
    }
    // ScriptProcessor 必须接到 destination 才会触发；gain=0 保证用户听不到声音
    silent = ctx.createGain()
    silent.gain.value = 0
    source.connect(processor)
    processor.connect(silent)
    silent.connect(ctx.destination)

    const total = durationMs > 0 ? durationMs : MAX_VIDEO_DURATION_MS
    progressTimer = window.setInterval(() => {
      const pct = durationMs > 0 ? Math.min(99, Math.round((video.currentTime * 1000 / total) * 100)) : 0
      opts.onProgress?.(pct)
    }, 250)
    // 播放卡死（无 ended）时的兜底：比视频时长多留 15 秒
    watchTimer = window.setTimeout(() => { video.pause() }, total + 15000)

    await waitFor(video, 'ended', opts.signal, total + 20000)
    opts.onProgress?.(100)
    if (aborted || opts.signal?.aborted) return { ok: false, reason: 'aborted' }

    const joined = new Float32Array(chunks.reduce((n, c) => n + c.length, 0))
    let offset = 0
    for (const c of chunks) { joined.set(c, offset); offset += c.length }
    if (joined.length === 0) return { ok: false, reason: 'decode-failed', detail: '没有从视频里提取到音轨' }

    const pcm = resampleToPcm16(joined, ctx.sampleRate || 44100)
    const wav = pcmToWav(pcm, EXTRACT_TARGET_RATE)
    return { ok: true, wav, durationMs }
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    if (aborted || msg === 'aborted' || opts.signal?.aborted) return { ok: false, reason: 'aborted' }
    if (msg === 'timeout') return { ok: false, reason: 'timeout', detail: '提取音轨超时，请换一段更短的视频' }
    return { ok: false, reason: 'decode-failed', detail: '视频音轨提取失败，请改用音频文件' }
  } finally {
    window.clearInterval(progressTimer)
    window.clearTimeout(watchTimer)
    opts.signal?.removeEventListener('abort', onAbort)
    try { video.pause() } catch { /* 忽略 */ }
    try { source?.disconnect() } catch { /* 忽略 */ }
    try { processor?.disconnect() } catch { /* 忽略 */ }
    try { silent?.disconnect() } catch { /* 忽略 */ }
    video.removeAttribute('src')
    try { video.load() } catch { /* 忽略 */ }
    try { URL.revokeObjectURL(objectUrl) } catch { /* 忽略 */ }
    try { await ctx?.close() } catch { /* 忽略 */ }
  }
}
