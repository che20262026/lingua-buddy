/**
 * LinguaBuddy · 大肥鱼 TTS 代理（Netlify Functions）
 * ------------------------------------------------------------------
 * 部署位置：netlify/functions/tts.ts → /.netlify/functions/tts
 *
 * 职责：浏览器不直连第三方语音服务，由本函数做四件事：
 *   1. 音色白名单（src/lib/ttsCatalog.ts）与文本清洗，杜绝任意 SSML 注入；
 *   2. 独立限流桶 `tts:` + IP，与 chat / eval / freetalk / asr 互不影响；
 *   3. 进程内 LRU 缓存（同一句回复重播不再打上游）；
 *   4. 统一降级外壳：任何失败都回 { ok:false, fallback:true }，
 *      前端自动退回浏览器原生朗读，绝不打断聊天。
 *
 * 真实上游封装在 netlify/lib/ttsEdgeProvider.ts（@andresaya/edge-tts，
 * GPL-3.0，免密钥）。本文件在测试时可通过 options.synth 注入假实现，
 * 因此冒烟不需要外网。
 *
 * 契约：
 *   GET  → { ok, voices, defaultVoice, configured }，不计数
 *   POST → { text, voice?, rate?, pitch? } → { ok:true, audio:base64, mime }
 *          429 → { ok:false, fallback:true, rateLimited:true, scope, error }
 *          其它失败 → { ok:false, fallback:true, error }
 */

import type { NetlifyEvent, NetlifyResult } from './chat'
import {
  checkRateLimit, clientIp, parseLimit, rateLimitHeaders,
  type RateLimitConfig, type RateLimitDecision,
} from '../lib/rateLimit'
import type { TtsSynth } from '../lib/ttsTypes'
import {
  DEFAULT_TTS_VOICE, TTS_VOICE_OPTIONS, isTtsVoiceId,
} from '../../src/lib/ttsCatalog'

export interface TtsRequest {
  method?: string
  body?: unknown
  headers?: Record<string, string | undefined>
}
export interface TtsResult {
  statusCode: number
  headers: Record<string, string>
  body: string
}
export interface TtsInvokeOptions {
  /** 仅供本地联调 / 冒烟注入；生产 handler 不传 */
  synth?: TtsSynth
}

/** 默认音色重导出：本地联调与冒烟断言共用同一个常量 */
export { DEFAULT_TTS_VOICE }
const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
export const TTS_PER_MINUTE = 8
export const TTS_PER_DAY = 50
export const TTS_RATE_LIMIT_MESSAGE = '语音合成太频繁了，稍后再聊'
/** AI 回复上限 1200 字，合成只取前 800 字，防止超长音频拖慢函数 */
export const TTS_MAX_TEXT_CHARS = 800
/** 与上游 provider 的 8s 对齐；超过即放弃并降级 */
const UPSTREAM_TIMEOUT_MS = 9_000
/** 进程内缓存上限：重播 / 同一句多用户共用，防无界增长 */
const CACHE_LIMIT = 120

const cache = new Map<string, string>()
/** 冒烟与本地调试可清空缓存，避免跨用例污染 */
export function resetTtsCache(): void { cache.clear() }

export function readTtsRateLimitConfig(env: NodeJS.ProcessEnv = process.env): RateLimitConfig {
  return {
    perMinute: parseLimit(env.TTS_RATE_LIMIT_PER_MINUTE, TTS_PER_MINUTE),
    perDay: parseLimit(env.TTS_RATE_LIMIT_PER_DAY, TTS_PER_DAY),
  }
}

/** 清洗不可信文本：剥控制字符、压平空白、限长；不改动标点与大小写 */
export function sanitizeTtsText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TTS_MAX_TEXT_CHARS)
}

/** 数值钳制：非法值回落默认，绝不把 NaN 传给上游 */
export function clampTtsNumber(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** 缓存键覆盖全部影响音频的输入，音色非法时统一收敛到默认音色 */
export function ttsCacheKey(text: string, voice: string, rate: number, pitch: number): string {
  return `${voice}|${rate}|${pitch}|${text}`
}

function fallbackBody(error: string) {
  return { ok: false, fallback: true as const, error }
}

function jsonResult(statusCode: number, payload: unknown): TtsResult {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE },
    body: JSON.stringify(payload),
  }
}

function rateLimitedResult(decision: RateLimitDecision): TtsResult {
  return {
    statusCode: 429,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...NO_STORE,
      ...rateLimitHeaders(decision),
      /** 显式写出便于契约审计；值与 rateLimitHeaders 完全一致 */
      'Retry-After': String(decision.retryAfterSeconds),
    },
    body: JSON.stringify({
      ok: false,
      fallback: true,
      rateLimited: true,
      scope: decision.scope === 'day' ? 'day' : 'minute',
      error: TTS_RATE_LIMIT_MESSAGE,
      retryAfterSeconds: decision.retryAfterSeconds,
    }),
  }
}

function friendly(err: unknown): string {
  const name = (err as { name?: string })?.name || ''
  if (name === 'AbortError') return '合成超时'
  const msg = err instanceof Error ? err.message : String(err)
  return msg.replace(/sk-[A-Za-z0-9_-]{6,}/g, 'sk-***').slice(0, 100)
}

/** Uint8Array → base64：Node 用 Buffer，纯 JS 环境分块 btoa 避免爆栈 */
function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64')
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(out)
}

/**
 * 单一真源：handler 与本地 Express 共用。
 * options.synth 只为测试 / --mock 存在；生产路径永远走 Edge provider。
 */
export async function invokeTts(req: TtsRequest, options?: TtsInvokeOptions): Promise<TtsResult> {
  try {
    const method = String(req.method || 'GET').toUpperCase()
    if (method === 'OPTIONS') {
      return { statusCode: 204, headers: { ...NO_STORE, Allow: 'GET, POST, OPTIONS' }, body: '' }
    }

    if (method === 'GET') {
      return jsonResult(200, {
        ok: true,
        configured: String(process.env.TTS_ENABLED || '').trim() !== '0',
        voices: TTS_VOICE_OPTIONS.map((v) => ({ id: v.id, label: v.label, description: v.description })),
        defaultVoice: DEFAULT_TTS_VOICE,
        provider: 'edge-tts',
        message: '音色由服务端代理合成；失败时自动退回浏览器朗读',
      })
    }
    if (method !== 'POST') return jsonResult(405, fallbackBody('仅支持 GET / POST 请求'))
    if (String(process.env.TTS_ENABLED || '').trim() === '0') {
      return jsonResult(503, fallbackBody('语音合成已关闭，浏览器朗读仍可使用'))
    }

    const decision = checkRateLimit(`tts:${clientIp(req.headers)}`, readTtsRateLimitConfig())
    if (!decision.allowed) return rateLimitedResult(decision)

    let raw: Record<string, unknown>
    try {
      const parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body
      if (!parsed || typeof parsed !== 'object') throw new Error('请求体为空')
      raw = parsed as Record<string, unknown>
    } catch {
      return jsonResult(400, fallbackBody('请求体不是合法 JSON'))
    }

    const text = sanitizeTtsText(raw.text)
    if (!text) return jsonResult(400, fallbackBody('没有可朗读的文字'))
    /** 音色白名单：非法值不进入上游，统一收敛到默认音色 */
    const voice = isTtsVoiceId(raw.voice) ? raw.voice : DEFAULT_TTS_VOICE
    const rate = clampTtsNumber(raw.rate, 0, -100, 200)
    const pitch = clampTtsNumber(raw.pitch, 0, -100, 100)
    const key = ttsCacheKey(text, voice, rate, pitch)

    const hit = cache.get(key)
    if (hit) {
      return jsonResult(200, {
        ok: true, audio: hit, mime: 'audio/mpeg', voice, cached: true,
        ...rateLimitHeaders(decision),
      })
    }

    const synth = options?.synth
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller?.abort()
        reject(Object.assign(new Error('合成超时'), { name: 'AbortError' }))
      }, UPSTREAM_TIMEOUT_MS)
    })
    let audio: Uint8Array
    try {
      const work = synth
        ? synth({ text, voice, rate, pitch, ...(controller ? { signal: controller.signal } : {}) })
        : (await import('../lib/ttsEdgeProvider')).synthesizeEdge({
            text, voice, rate, pitch, ...(controller ? { signal: controller.signal } : {}),
          })
      audio = await Promise.race([work, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }

    if (!audio?.length) return jsonResult(502, fallbackBody('上游没有返回音频'))
    if (cache.size >= CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      if (oldest) cache.delete(oldest)
    }
    cache.set(key, toBase64(audio))
    return jsonResult(200, {
      ok: true, audio: cache.get(key), mime: 'audio/mpeg', voice, cached: false,
      ...rateLimitHeaders(decision),
    })
  } catch (err) {
    return jsonResult(504, fallbackBody(`语音合成失败：${friendly(err)}，已退回浏览器朗读。`))
  }
}

/** Netlify Functions 入口：event → invokeTts → { statusCode, headers, body } */
export const handler = async (event: NetlifyEvent): Promise<NetlifyResult> => {
  let rawBody: unknown = event.body ?? undefined
  if (typeof rawBody === 'string' && event.isBase64Encoded && typeof Buffer !== 'undefined') {
    rawBody = Buffer.from(rawBody, 'base64').toString('utf8')
  }
  try {
    const result = await invokeTts({
      method: event.httpMethod || 'GET',
      body: rawBody,
      headers: event.headers,
    })
    return { statusCode: result.statusCode, headers: result.headers, body: result.body }
  } catch (err) {
    return {
      statusCode: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...NO_STORE },
      body: JSON.stringify(fallbackBody(`TTS 函数异常：${friendly(err)}`)),
    }
  }
}
