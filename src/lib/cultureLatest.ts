/* ================================================================
 * 每日滚动视频：类型 + 纯逻辑（前端 / 同步脚本 / 冒烟共用单一真源）
 *
 * 合规红线（代码层实现，不是口头承诺）：
 *  - 只存元数据：id / title / cover / embedUrl / sourcePlatform / publishDate
 *    + watchUrl / attribution / licenseNote；绝不出现任何视频文件地址；
 *  - cover 只是官方缩略图的 URL 字符串，不下载、不转存、不托管；
 *  - embedUrl 只能由官方 ID / slug 拼出官方 embed 域名，出站前再校验一次；
 *  - 拉取失败不覆盖旧 JSON，前端读不到就回退构建期快照，永不白屏。
 *
 * 滚动规则：最多收 10 条新条目，合并去重后按 publishDate 降序恒取 20 条。
 * 新条目不足 10 条时用较旧的条目自然补位，绝不为了凑数放宽来源。
 * ================================================================ */

export type CultureLatestPlatform = 'ted' | 'youtube'

export interface CultureLatestItem {
  /** 稳定键：ted-<slug> / yt-<11 位官方 ID> */
  id: string
  /** 平台原始标题，不做中文改写 */
  title: string
  /** 官方缩略图 URL；空串表示用 CSS 渐变占位，不下载任何图片 */
  cover: string
  /** 仅官方 embed 域名；空串表示不可嵌入，UI 必须降级外链 */
  embedUrl: string
  sourcePlatform: CultureLatestPlatform
  /** ISO 8601 发布日期 */
  publishDate: string
  /** 官方原页面，降级按钮用 */
  watchUrl: string
  /** 官方视频 ID 或 TED slug，只用于构造 embedUrl */
  videoId: string
  attribution: string
  licenseNote: string
}

export interface CultureLatestPayload {
  schemaVersion: number
  generatedAt: string
  mode: 'live' | 'mock'
  sourceNote: string
  items: CultureLatestItem[]
}

export const LATEST_SCHEMA_VERSION = 1
export const LATEST_KEEP = 20
export const LATEST_MAX_NEW = 10

/** 任何出现即判定为「下载 / 抓流 / 转存」的禁区标记 */
export const LATEST_FORBIDDEN_MARKERS = [
  '.mp4', '.m3u8', '.mpd', '.webm', '.mov', '.mkv',
  'videoplayback', 'get_video_info', 'youtube-dl', 'yt-dlp',
  'captions.download', 'search.list', '/stream/', 'download=1',
] as const

const EMBED_PREFIX: Record<CultureLatestPlatform, string[]> = {
  ted: ['https://embed.ted.com/talks/'],
  youtube: [
    'https://www.youtube-nocookie.com/embed/',
    'https://www.youtube.com/embed/',
  ],
}

const LICENSE: Record<CultureLatestPlatform, { attribution: string; licenseNote: string }> = {
  ted: {
    attribution: 'TED Talks（CC BY-NC-ND 4.0）· 保留原作者与原页面链接',
    licenseNote: '仅通过 TED 官方嵌入播放器播放，不下载、不转存、不衍生；商业使用需另行授权。',
  },
  youtube: {
    attribution: '官方频道 · 保留原频道与原页面链接',
    licenseNote: '仅通过 YouTube 官方嵌入播放器播放，不下载、不转存、不抓加密直链。',
  },
}

/** 命中下载 / 抓流禁区即视为不合规 */
export function hasForbiddenMarker(raw: string): boolean {
  const s = String(raw || '').toLowerCase()
  return LATEST_FORBIDDEN_MARKERS.some((m) => s.includes(m))
}

/** embedUrl 是否落在官方白名单域名，且没有禁区标记 */
export function isAllowedEmbedUrl(url: string, platform: CultureLatestPlatform): boolean {
  if (!url || hasForbiddenMarker(url)) return false
  return (EMBED_PREFIX[platform] || []).some((p) => url.startsWith(p))
}

/** TED slug → 官方 embed URL（slug 不能是 URL，防止拼出任意目标） */
export function makeTedEmbedUrl(slug: string): string {
  if (!slug || /[/:?&=]/.test(slug) || hasForbiddenMarker(slug)) return ''
  return `https://embed.ted.com/talks/${encodeURIComponent(slug)}`
}

/** YouTube 11 位官方 ID → 官方 embed URL（隐私增强域名优先） */
export function makeYouTubeEmbedUrl(videoId: string): string {
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId) || hasForbiddenMarker(videoId)) return ''
  return `https://www.youtube-nocookie.com/embed/${videoId}`
}

/** 严格的条目校验：任何不合规字段都让整条作废，不进列表 */
export function isValidLatestItem(item: unknown): item is CultureLatestItem {
  if (!item || typeof item !== 'object') return false
  const v = item as Partial<CultureLatestItem>
  if (typeof v.id !== 'string' || !v.id.trim()) return false
  if (typeof v.title !== 'string' || !v.title.trim()) return false
  if (typeof v.videoId !== 'string' || !v.videoId.trim()) return false
  if (v.sourcePlatform !== 'ted' && v.sourcePlatform !== 'youtube') return false
  if (typeof v.publishDate !== 'string' || !Number.isFinite(Date.parse(v.publishDate))) return false
  if (typeof v.watchUrl !== 'string' || !/^https?:\/\//.test(v.watchUrl)) return false
  if (typeof v.attribution !== 'string' || typeof v.licenseNote !== 'string') return false
  if (typeof v.cover !== 'string' || typeof v.embedUrl !== 'string') return false
  if (hasForbiddenMarker(v.watchUrl) || hasForbiddenMarker(v.cover)
    || hasForbiddenMarker(v.videoId) || hasForbiddenMarker(v.id)) return false
  // embedUrl 允许为空（不可嵌入 → 降级外链）；非空必须命中官方域名
  if (v.embedUrl && !isAllowedEmbedUrl(v.embedUrl, v.sourcePlatform)) return false
  return true
}

const byDateDesc = (a: CultureLatestItem, b: CultureLatestItem) =>
  Date.parse(b.publishDate) - Date.parse(a.publishDate) || a.id.localeCompare(b.id)

export interface RollResult {
  items: CultureLatestItem[]
  added: string[]
  removed: string[]
}

/**
 * 滚动截断：最多收 maxNew 条新条目，合并去重后按发布日期降序恒取 keep 条。
 * 同 id 以新来的条目为准（同形词/同视频只保留一份），旧列表其余条目原样保留。
 */
export function rollLatest(
  previous: CultureLatestItem[],
  incoming: CultureLatestItem[],
  keep = LATEST_KEEP,
  maxNew = LATEST_MAX_NEW,
): RollResult {
  const safePrevious = (previous || []).filter(isValidLatestItem)
  const fresh = (incoming || []).filter(isValidLatestItem)
    .sort(byDateDesc).slice(0, Math.max(0, maxNew))

  const prevIds = new Set(safePrevious.map((i) => i.id))
  const merged = new Map<string, CultureLatestItem>()
  for (const item of safePrevious) merged.set(item.id, item)
  for (const item of fresh) merged.set(item.id, item)

  const items = [...merged.values()].sort(byDateDesc).slice(0, Math.max(1, keep))
  const keptIds = new Set(items.map((i) => i.id))
  return {
    items,
    added: fresh.filter((i) => !prevIds.has(i.id)).map((i) => i.id),
    removed: [...merged.keys()].filter((id) => !keptIds.has(id)),
  }
}

/** 合成一个条目：来源只由调用方给的官方 ID / slug 决定，不做任何猜测 */
export function buildLatestItem(
  platform: CultureLatestPlatform,
  videoId: string,
  title: string,
  publishDate: string,
  cover = '',
): CultureLatestItem | null {
  const id = `${platform === 'ted' ? 'ted' : 'yt'}-${videoId}`
  const embedUrl = platform === 'ted' ? makeTedEmbedUrl(videoId) : makeYouTubeEmbedUrl(videoId)
  const watchUrl = platform === 'ted'
    ? `https://www.ted.com/talks/${encodeURIComponent(videoId)}`
    : `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
  const meta = LICENSE[platform]
  const item: CultureLatestItem = {
    id, title, cover, embedUrl, sourcePlatform: platform, publishDate,
    watchUrl, videoId, attribution: meta.attribution, licenseNote: meta.licenseNote,
  }
  return isValidLatestItem(item) ? item : null
}

/* ----------------------------------------------------------------
 * Mock 样本：全部取自项目内已核实的官方 videoId（playlistRegistrySeed.ts），
 * 不新增任何未经验证的 ID；publishDate 是确定性的演示值，仅用于本地演练。
 * British Council 的嵌入权限未确认，按项目既有策略 embedUrl 留空只给外链。
 * ---------------------------------------------------------------- */
export const MOCK_OFFICIAL_IDS: Array<{ platform: CultureLatestPlatform; videoId: string; title: string; embeddable: boolean }> = [
  { platform: 'youtube', videoId: 'zn_CcrXMeQM', title: "Let's Teach English · classroom language", embeddable: true },
  { platform: 'youtube', videoId: 'lcW9PqvUPpY', title: 'Lets Learn English with Anna · greetings', embeddable: true },
  { platform: 'youtube', videoId: '5dLIMEIXuR0', title: 'Everyday conversations · Level 2 review', embeddable: true },
  { platform: 'youtube', videoId: '2XPctdx-z5s', title: 'Making plans with a friend', embeddable: true },
  { platform: 'youtube', videoId: 'sW8HIAWrd0E', title: 'English in a Minute · everyday idioms', embeddable: true },
  { platform: 'youtube', videoId: 'OUE-oM-69jQ', title: 'Watch & Learn · short news expressions', embeddable: true },
  { platform: 'youtube', videoId: 'jqfolCH1RyI', title: 'Learning English on U.S. Route 66', embeddable: true },
  { platform: 'youtube', videoId: 'V6gZzJXAiEw', title: 'Landmarks and civic stories', embeddable: true },
  { platform: 'youtube', videoId: 'Ld5X3C_8OdM', title: 'News literacy · checking a source', embeddable: true },
  { platform: 'youtube', videoId: '_rl9aNEF3yI', title: 'Reading the news slowly', embeddable: true },
  { platform: 'youtube', videoId: 'uJ_d-UD0xPE', title: 'A poem about history and voice', embeddable: true },
  { platform: 'youtube', videoId: 'ZEE-a0r-lXo', title: 'The myth of Pandoras box', embeddable: true },
  { platform: 'youtube', videoId: 'Qytj-DbXMKQ', title: 'A Norse myth, retold', embeddable: true },
  { platform: 'youtube', videoId: 'aQbyVYUob1o', title: 'An Irish legend', embeddable: true },
  { platform: 'youtube', videoId: 'may2s9j4RLk', title: 'The Chinese zodiac, explained', embeddable: true },
  { platform: 'youtube', videoId: 'Ul9ysDvkuLA', title: 'A Cambodian folktale', embeddable: true },
  { platform: 'youtube', videoId: 'Q-SQePXWfAU', title: 'What to say · a Mini English Lesson', embeddable: false },
  { platform: 'youtube', videoId: 'u1xBhFhDvz8', title: 'Speaking practice · short answers', embeddable: false },
  { platform: 'youtube', videoId: 'AvxmoB8UZ8Q', title: 'Interview language · podcast clip', embeddable: false },
  { platform: 'youtube', videoId: 'RDyljcd6z7I', title: 'IELTS speaking workshop', embeddable: false },
  { platform: 'youtube', videoId: 'nVDOZu92k-M', title: 'Exploring English · Shakespeare', embeddable: false },
  { platform: 'youtube', videoId: 'VcA5diHiTHk', title: 'A live lesson on performance', embeddable: false },
]

/** 生成 mock 条目流；base 固定，保证同一天多次运行结果一致 */
export function makeMockLatest(base = new Date('2026-11-20T12:00:00Z')): CultureLatestItem[] {
  const out: CultureLatestItem[] = []
  MOCK_OFFICIAL_IDS.forEach((s, i) => {
    const d = new Date(base.getTime() - i * 24 * 3600 * 1000)
    const item = buildLatestItem(s.platform, s.videoId, s.title, d.toISOString())
    if (!item) return
    if (!s.embeddable) item.embedUrl = ''
    out.push(item)
  })
  return out
}
