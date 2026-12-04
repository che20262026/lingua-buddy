/* ================================================================
 * 轻量 Markdown 块解析（零依赖，纯函数）
 * ------------------------------------------------------------------
 * 只识别大模型解析结果实际会用的形态：## 标题 / 无序列表 / 有序列表 / 段落。
 * 严格保持原文顺序，不重排、不过滤、不改写 —— UI 返回什么顺序就展示什么顺序。
 * 抽到独立 .ts 便于冒烟在 jsdom 里直接单测。
 * ================================================================ */

export interface ParsedBlock {
  kind: 'heading' | 'list' | 'paragraph'
  text: string
  items?: string[]
  ordered?: boolean
}

export function parseMarkdownBlocks(content: string): ParsedBlock[] {
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n')
  const blocks: ParsedBlock[] = []
  let paragraph: string[] = []
  let list: string[] = []
  let ordered = false

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ kind: 'paragraph', text: paragraph.join(' ').trim() })
      paragraph = []
    }
  }
  const flushList = () => {
    if (list.length) {
      blocks.push({ kind: 'list', text: '', items: [...list], ordered })
      list = []
    }
  }

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) { flushParagraph(); flushList(); continue }
    const heading = /^#{1,4}\s+(.*)$/.exec(line)
    if (heading) {
      flushParagraph(); flushList()
      blocks.push({ kind: 'heading', text: heading[1].trim() })
      continue
    }
    const bullet = /^[-*+]\s+(.*)$/.exec(line)
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flushParagraph()
      if (list.length && ordered === !!numbered) {
        list.push((bullet || numbered)![1].trim())
      } else {
        flushList()
        ordered = !!numbered
        list.push((bullet || numbered)![1].trim())
      }
      continue
    }
    flushList()
    paragraph.push(line)
  }
  flushParagraph()
  flushList()
  return blocks
}
