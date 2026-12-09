/**
 * Edge TTS provider（服务端唯一真实上游）
 * ------------------------------------------------------------------
 * 使用开源 @andresaya/edge-tts（GPL-3.0）封装 Edge「大声朗读」的
 * 在线神经音色：免密钥、免 Edge 浏览器，Node 18/20/24 可用。
 *
 * 隔离约定：
 *   - 此文件只在 invokeTts 真正需要合成时动态 import，冒烟测试通过
 *     注入假 synth 走同一条链路，不需要外网、也不加载本文件；
 *   - 上游端点由 provider 负责，业务函数只认 TtsSynth 接口；
 *   - 音色与文本由调用方白名单 + 长度校验后才到这里，绝不拼接任意 URL。
 */

import type { TtsSynth } from './ttsTypes'

/** 与 netlify/functions/tts.ts 的 9s 总闸门对齐，留 1s 给网络抖动 */
const UPSTREAM_TIMEOUT_MS = 8_000

export const synthesizeEdge: TtsSynth = async ({ text, voice, rate, pitch, signal }) => {
  const { EdgeTTS } = await import('@andresaya/edge-tts')
  const client = new EdgeTTS({ timeout: UPSTREAM_TIMEOUT_MS })
  const result = await client.generate(text, voice, {
    rate: `${rate >= 0 ? '+' : ''}${Math.round(rate)}%`,
    pitch: `${pitch >= 0 ? '+' : ''}${Math.round(pitch)}Hz`,
    volume: 90,
    outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
    timeout: UPSTREAM_TIMEOUT_MS,
    ...(signal ? { signal } : {}),
  })
  if (!result?.audio?.length) throw new Error('上游没有返回音频')
  return result.audio
}
