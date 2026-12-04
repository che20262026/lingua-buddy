/**
 * [Token 治理] 服务端模型分流（只在 Netlify Functions 使用，绝不打进浏览器 bundle）
 * ------------------------------------------------------------------
 * LLM_MODEL          旗舰模型：深度解析 / 口语打分 / 会话总结 / 视觉
 * LLM_MODEL_LITE     轻量模型：日常对话 / 查词释义 / 闲聊短回复
 *                    未配置时自动回退 LLM_MODEL，零配置不改变现有行为。
 * .env.example 是逐字节 FROZEN 文件，故只在这里写文档，不改它。
 */
import {
  CHAT_MAX_TOKENS, ANALYSIS_MAX_TOKENS, CASUAL_MAX_TOKENS,
  SUMMARY_MAX_TOKENS, JUDGE_MAX_TOKENS, MEMORY_MAX_TOKENS, clampMaxTokens,
} from './contextWindow'

export const ROUTING_DEFAULT_MODEL = 'deepseek-chat'

export type TaskKind = 'chat' | 'casual' | 'summary' | 'judge' | 'analysis' | 'memory'

export interface RoutedModels {
  lite: string
  flagship: string
}

/** 读环境变量；允许注入 env 便于冒烟直测，不依赖任何全局状态 */
export function readRoutedModels(env: Record<string, string | undefined> = {}): RoutedModels {
  const flagship = String(env.LLM_MODEL || '').trim() || ROUTING_DEFAULT_MODEL
  const lite = String(env.LLM_MODEL_LITE || '').trim() || flagship
  return { lite, flagship }
}

/** 任务 → 模型：只有轻量任务走 lite，深度任务一律 flagship */
export function modelForTask(task: TaskKind, models: RoutedModels): string {
  return task === 'chat' || task === 'casual' || task === 'memory' ? models.lite : models.flagship
}

/** 任务 → 默认输出上限；解析类 1000，对话类 700（授权值），其余 300 */
export function maxTokensForTask(task: TaskKind): number {
  switch (task) {
    case 'analysis': return ANALYSIS_MAX_TOKENS
    case 'chat': return CHAT_MAX_TOKENS
    case 'casual': return CASUAL_MAX_TOKENS
    case 'summary': return SUMMARY_MAX_TOKENS
    case 'judge': return JUDGE_MAX_TOKENS
    case 'memory': return MEMORY_MAX_TOKENS
  }
}

/** 服务端从请求体取覆盖值：非法的丢掉，合法的钳制在上限内 */
export function resolveMaxTokens(task: TaskKind, raw?: unknown): number {
  return clampMaxTokens(raw, maxTokensForTask(task))
}
