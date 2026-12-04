/* ================================================================
 * 轻量 Markdown 渲染（零依赖）
 * ------------------------------------------------------------------
 * 只处理大模型解析结果实际会用的四种形态：
 *   ## 二级标题 / 无序列表 / 有序列表 / 段落 + **加粗** + `行内代码`
 * 绝不重排、过滤或改写内容顺序——大模型返回什么顺序就展示什么顺序。
 * 不引 react-markdown / marked，不碰 FROZEN 依赖清单。
 * ================================================================ */

import type { ReactNode } from 'react'
import { parseMarkdownBlocks } from '../lib/markdownBlocks'

export { parseMarkdownBlocks } from '../lib/markdownBlocks'
export type { ParsedBlock } from '../lib/markdownBlocks'

/** 行内样式：**加粗** 与 `代码`；不解析链接/图片，避免注入外链 */
function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let m: RegExpExecArray | null
  let key = 0
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const token = m[0]
    if (token.startsWith('**')) {
      out.push(<strong key={key++} className="font-black text-ink">{token.slice(2, -2)}</strong>)
    } else {
      out.push(<code key={key++} className="rounded bg-brand-50 px-1 py-0.5 font-mono text-[11px] text-brand-700">{token.slice(1, -1)}</code>)
    }
    last = m.index + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/** 骨架屏：等待 20 秒大模型时的可见进度，不白屏、不假装在思考 */
export function MarkdownSkeleton({ label = '正在深度解析文化现象…' }: { label?: string }) {
  return (
    <div data-testid="markdown-skeleton" role="status" aria-live="polite" className="space-y-3 py-2">
      <div className="flex items-center gap-2 text-[12px] font-semibold text-brand-600">
        <span className="h-3 w-3 animate-pulse rounded-full bg-brand-500" />
        {label}
      </div>
      <div className="h-3 w-1/3 animate-pulse rounded bg-brand-100" />
      <div className="space-y-2">
        <div className="h-2.5 w-full animate-pulse rounded bg-brand-50" />
        <div className="h-2.5 w-11/12 animate-pulse rounded bg-brand-50" />
        <div className="h-2.5 w-4/6 animate-pulse rounded bg-brand-50" />
      </div>
    </div>
  )
}

/** 结构化解析结果：标题层级清晰、列表留白、正文不丢原始顺序 */
export function MarkdownBlock({ content, testId }: { content: string; testId?: string }) {
  const blocks = parseMarkdownBlocks(content)
  return (
    <div data-testid={testId} className="space-y-3 text-[13px] leading-relaxed text-ink">
      {blocks.map((b, i) => {
        if (b.kind === 'heading') {
          return (
            <h3 key={i} className="border-b border-brand-50 pb-1 text-[13px] font-black text-brand-700">
              {renderInline(b.text)}
            </h3>
          )
        }
        if (b.kind === 'list') {
          const Tag = b.ordered ? 'ol' : 'ul'
          return (
            <Tag key={i} className={`${b.ordered ? 'list-decimal' : 'list-disc'} space-y-1 pl-5 marker:text-brand-400`}>
              {b.items?.map((item, j) => <li key={j} className="break-words">{renderInline(item)}</li>)}
            </Tag>
          )
        }
        return <p key={i} className="whitespace-pre-wrap break-words">{renderInline(b.text)}</p>
      })}
    </div>
  )
}
