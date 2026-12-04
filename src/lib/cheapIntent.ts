/**
 * [Token 治理] 简单意图前置拦截
 * ------------------------------------------------------------------
 * 1–2 个词的寒暄没有解析价值，本地演示回复足够体面。
 * 关键体验约束：第一轮**绝不拦截**——大肥鱼和场景 AI 需要完整展示角色人设，
 * 从第二轮起才走本地 Mock，零云端请求、零 Token。
 * 纯函数，无 DOM / 网络依赖，冒烟可直接断言。
 */

const GREETING = /^(?:hi|hello|hey|yo|嗨|你好|哈喽|在吗|嗨呀|hello there|good morning|good evening)[!！。.?？~～\s]*$/i

/** 是否属于无解析价值的短问候 */
export function isCheapGreeting(text: string): boolean {
  const t = String(text || '').trim()
  if (!t || t.length > 16) return false
  if (t.split(/\s+/).filter(Boolean).length > 2) return false
  return GREETING.test(t)
}

/**
 * turn 从 0 开始（第 1 轮 = 0）。
 * turn >= 1 才允许拦截，保证首轮真实 AI 把人设、语气和角色卡演到位。
 */
export function shouldUseLocalMock(text: string, turn: number): boolean {
  return Number.isFinite(turn) && turn >= 1 && isCheapGreeting(text)
}
