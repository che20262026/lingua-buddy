/** TTS 合成的注入接口：真实 provider 与冒烟假 provider 共用同一签名 */
export interface TtsSynthesisInput {
  text: string
  /** Edge TTS 音色 ShortName（已由调用方白名单校验） */
  voice: string
  /** 相对语速百分比：0 = 原速，范围 -100…200 */
  rate: number
  /** 相对音高 Hz：0 = 原调，范围 -100…100 */
  pitch: number
  signal?: AbortSignal
}

export type TtsSynth = (input: TtsSynthesisInput) => Promise<Uint8Array>
