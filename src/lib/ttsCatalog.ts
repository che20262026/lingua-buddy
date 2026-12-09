/**
 * 服务端 TTS 音色目录（前后端共用的白名单）
 * ------------------------------------------------------------------
 * 与全局语音面板的铁律严格隔离：
 *   - 全局面板的音色只能来自浏览器 speechSynthesis.getVoices()；
 *   - 这里列的是 **Edge TTS 服务端音色 ID**，只用于调用自有代理函数，
 *     绝不写进 useSpeech() / voiceTypes.ts 的设备音色列表。
 *
 * 音色 ID 取自 Edge 大声朗读（Edge Neural TTS）公开音色命名；
 * 服务端代理只接受本白名单内的值，杜绝把任意字符串拼进上游 SSML。
 */

export interface TtsVoiceOption {
  /** Edge TTS ShortName，服务端白名单唯一键 */
  id: string
  /** 界面展示名 */
  label: string
  /** 一句话性格说明 */
  description: string
}

/** 默认音色：二次元少女，最贴合「鲸鱼娘」人设 */
export const DEFAULT_TTS_VOICE = 'zh-CN-XiaoyiNeural'

export const TTS_VOICE_OPTIONS: readonly TtsVoiceOption[] = [
  { id: 'zh-CN-XiaoyiNeural', label: '二次元少女', description: '轻快灵动，鲸鱼娘默认声线' },
  { id: 'zh-CN-XiaoxiaoNeural', label: '温柔姐姐', description: '柔和自然，适合慢速闲聊' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', label: '元气少女', description: '活泼俏皮，带一点小傲娇' },
  { id: 'zh-CN-YunxiNeural', label: '阳光少年', description: '清朗明亮，换一种性格聊聊' },
  { id: 'en-US-JennyNeural', label: '美式自然', description: '地道美音，英语句子更清楚' },
  { id: 'en-GB-SoniaNeural', label: '英式优雅', description: '英伦腔，配工作大肥鱼很搭' },
]

/** 上游断线时仍可朗读的兜底音色（英文） */
export const TTS_FALLBACK_VOICE = 'en-US-JennyNeural'

/** 服务端白名单判定：只认目录内的精确 ID */
export function isTtsVoiceId(value: unknown): value is string {
  return typeof value === 'string'
    && TTS_VOICE_OPTIONS.some((v) => v.id === value)
}

/** 展示名；未知 ID 不回显原始字符串，统一标为默认 */
export function ttsVoiceLabel(id: string): string {
  return TTS_VOICE_OPTIONS.find((v) => v.id === id)?.label ?? TTS_VOICE_OPTIONS[0].label
}
