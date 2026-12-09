/**
 * 大肥鱼「友好建议」契约（前后端共用）
 * ------------------------------------------------------------------
 * 用户练习目标 + 音频特征统计 → 隐藏 Prompt → 大肥鱼的鼓励式小建议。
 *
 * 三条边界：
 *   1. 只传客观可测的节奏统计，绝不传「发音对不对」的结论——
 *      浏览器声学特征测不出音素、重音与口音（与 VoiceAssessmentAgent 同一诚实边界）；
 *   2. 目标只允许预设 id 或 ≤40 字自定义文本，服务端按不可信数据清洗；
 *   3. 建议文案只做鼓励 + 一个可执行动作，不出现分数、Band、考官腔。
 */

import { VOICE_DISCLAIMER } from '../services/voiceAssessor'

export type FreeTalkGoalId = 'pace' | 'past' | 'fluent' | 'custom'

export interface FreeTalkGoalOption {
  id: FreeTalkGoalId
  label: string
  /** 注入隐藏 Prompt 的目标描述 */
  prompt: string
}

export const FREE_TALK_GOALS: readonly FreeTalkGoalOption[] = [
  { id: 'pace', label: '语速适中', prompt: '希望练到语速适中：句子连贯，不忽快忽慢。' },
  { id: 'past', label: '多用过去式', prompt: '希望多练习过去式：讲事情时自然用上 was / were / -ed。' },
  { id: 'fluent', label: '表达流利', prompt: '希望表达更流利：少长停顿，学会用垫场句争取思考时间。' },
]

export const DEFAULT_FREE_TALK_GOAL: FreeTalkGoalId = 'pace'
export const MAX_CUSTOM_GOAL_CHARS = 40

/** 发给 freetalk 函数的音频特征：只保留节奏相关，字段白名单 */
export interface FreeTalkAudioStats {
  durationMs: number
  speechRateWpm: number
  pauseCount: number
  longestPauseMs: number
  silenceRatio: number
  clarity: number
  measured: boolean
}

/** 服务端清洗：非法值一律回落 0 / false，绝不把字符串拼进 Prompt */
export function normalizeAudioStats(raw: unknown): FreeTalkAudioStats {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const num = (key: keyof FreeTalkAudioStats, min: number, max: number) => {
    const n = typeof r[key] === 'number' ? r[key] as number : Number(r[key])
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : 0
  }
  return {
    durationMs: num('durationMs', 0, 120_000),
    speechRateWpm: num('speechRateWpm', 0, 300),
    pauseCount: num('pauseCount', 0, 30),
    longestPauseMs: num('longestPauseMs', 0, 120_000),
    silenceRatio: num('silenceRatio', 0, 100) / 100,
    clarity: num('clarity', 0, 100),
    measured: r.measured === true,
  }
}

export function isFreeTalkGoalId(value: unknown): value is FreeTalkGoalId {
  return typeof value === 'string'
    && (FREE_TALK_GOALS.some((g) => g.id === value) || value === 'custom')
}

/** 目标文案：预设用固定句子；自定义只取白名单长度内的纯文本 */
export function goalPrompt(id: FreeTalkGoalId, customText = ''): string {
  if (id === 'custom') {
    const clean = (customText || '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
    return clean ? `用户本次想练习：${clean.slice(0, MAX_CUSTOM_GOAL_CHARS)}。` : ''
  }
  return FREE_TALK_GOALS.find((g) => g.id === id)?.prompt || ''
}

/** 本地无网络时的鼓励式兜底建议：纯函数、稳定可复现 */
export function friendlyTipFromStats(id: FreeTalkGoalId, stats: FreeTalkAudioStats, transcript = ''): string {
  const wpm = stats.speechRateWpm
  if (id === 'past') {
    const usedPast = /\b(\w+ed|was|were|had|did|went|said|made|got)\b/i.test(transcript)
    return usedPast
      ? '这句里已经有过去式的影子了，很棒！下次把 -ed 的尾音轻轻送出来，听感会更完整 🌱'
      : '愿意把事情放到过去讲就很棒。下次试着先说 "I went..."，再从这里往下接，会自然很多 🌱'
  }
  if (id === 'fluent') {
    if (stats.measured && stats.pauseCount >= 2) {
      return `中间有 ${stats.pauseCount} 次小停顿，不过你把整句说完了，这点特别棒。卡住时用 "Let me think…" 垫一下，比沉默更自然 🌱`
    }
    return '这一句说得很顺，节奏没有被打断。保持这个感觉，再多聊两句就更自在了 🌱'
  }
  if (stats.measured && wpm > 0 && wpm < 90) {
    return '语速稳稳的，听得很清楚。下次试着把相邻两个词连起来，比如 "a bit of"，会更像聊天 🌱'
  }
  if (stats.measured && wpm > 170) {
    return '讲得很有活力！如果偶尔在逗号处停半拍，重点会更突出，听的人也更轻松 🌱'
  }
  return '开口把这句说完就已经很棒了。保持这个节奏，再和胖鱼多聊几句吧 🌱'
}

/** 免责声明复用既有常量：任何界面都不把节奏统计冒充发音评分 */
export const FREETALK_TIP_DISCLAIMER = VOICE_DISCLAIMER
