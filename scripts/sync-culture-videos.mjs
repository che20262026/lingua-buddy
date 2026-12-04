/* ================================================================
 * 文化板块 · 每日滚动视频同步脚本
 *
 * 用法：
 *   node scripts/sync-culture-videos.mjs                 # 真实拉取（两个官方 RSS）
 *   node scripts/sync-culture-videos.mjs --mock          # 零网络演练（已核实官方 ID）
 *   node scripts/sync-culture-videos.mjs --limit=3       # 每源只取 3 条（测试入口）
 *   node scripts/sync-culture-videos.mjs --dry-run       # 只打印结果，不写文件
 *
 * 合规边界：
 *   - 只请求官方公开 RSS 的元数据（标题 / 链接 / 发布日期 / 缩略图 URL）；
 *   - 不下载视频文件、不请求播放地址、不提取任何加密直链；
 *   - 输出条目全部经由 src/lib/cultureLatest.ts 的校验与官方 embed 构造；
 *   - 拉取失败 / 条目为 0 时不覆盖旧 JSON，保证前端永远有 20 条可展示。
 *
 * 数据源取证：
 *   - TED：https://feeds.feedburner.com/TEDTalks_video
 *     （TED 官方 TEDTalks video feed，多个 RSS 目录交叉确认，约 8-12 条/周）
 *   - YouTube：官方频道公开 RSS，无需 API Key。channel ID 来自公开引用，
 *     单一来源故支持环境变量 CULTURE_VOA_CHANNEL_ID 覆盖；失效时脚本不覆盖旧数据。
 * ================================================================ */

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { build as esbuild } from 'esbuild'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'public/culture-latest.json')
const LOGIC = path.join(ROOT, 'src/lib/cultureLatest.ts')

const argv = new Map()
for (const a of process.argv.slice(2)) {
  const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a)
  if (m) argv.set(m[1], m[2] ?? 'true')
}
const MOCK = argv.has('mock')
const DRY = argv.has('dry-run')
const LIMIT = Math.max(1, Number(argv.get('limit') || 0) || Infinity)
const TIMEOUT_MS = 12000

/** 加载 TS 纯逻辑：前端 / 脚本 / 冒烟共用同一份实现，杜绝规则漂移 */
async function loadLogic() {
  const outfile = path.join(tmpdir(), `__lb_culture_latest_${Date.now()}.cjs`)
  await esbuild({
    entryPoints: [LOGIC], bundle: true, platform: 'node', format: 'cjs',
    outfile, logLevel: 'silent',
  })
  const mod = await import(pathToFileURL(outfile).href)
  return mod.default ?? mod
}

/* ---------------- 源配置 ---------------- */

const TED_RSS = 'https://feeds.feedburner.com/TEDTalks_video'
const VOA_CHANNEL_ID = process.env.CULTURE_VOA_CHANNEL_ID || 'UCKyTokYo0nK2OA-az-sDijA'
const YT_RSS = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(VOA_CHANNEL_ID)}`

/* ---------------- 极简 XML 文本解析（无新依赖） ---------------- */

const decodeXml = (s) => String(s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&amp;/g, '&').trim()

const tag = (block, name) => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block)
  return m ? decodeXml(m[1]) : ''
}
const attr = (block, element, name) => {
  const m = new RegExp(`<${element}\\s[^>]*\\b${name}="([^"]*)"`, 'i').exec(block)
  return m ? decodeXml(m[1]) : ''
}
const blocks = (xml, name) =>
  [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, 'gi'))].map((m) => `<${name}>${m[1]}</${name}>`)

/** TED RSS item → 官方 slug + 元数据；只取链接里的 slug，不碰 any media URL */
function parseTedRss(xml, logic) {
  return blocks(xml, 'item').slice(0, LIMIT).map((item) => {
    const title = tag(item, 'title')
    const link = tag(item, 'link')
    const pubDate = tag(item, 'pubDate')
    const cover = attr(item, 'media:thumbnail', 'url')
      || attr(item, 'enclosure', 'url')
    const slug = (() => {
      try {
        const u = new URL(link)
        if (u.hostname.replace(/^www\./, '') !== 'ted.com') return ''
        const parts = u.pathname.split('/').filter(Boolean)
        return parts[0] === 'talks' ? parts[1] || '' : ''
      } catch { return '' }
    })()
    if (!slug || !title) return null
    const iso = Number.isFinite(Date.parse(pubDate)) ? new Date(pubDate).toISOString() : ''
    return iso ? logic.buildLatestItem('ted', slug, title, iso, cover) : null
  }).filter(Boolean)
}

/** YouTube Atom entry → 11 位官方 ID + 元数据；videoId 只来自官方 feed 的 yt:videoId */
function parseYouTubeAtom(xml, logic) {
  return blocks(xml, 'entry').slice(0, LIMIT).map((entry) => {
    const title = tag(entry, 'title')
    const videoId = tag(entry, 'yt:videoId')
    const published = tag(entry, 'published')
    const cover = attr(entry, 'media:thumbnail', 'url')
    const iso = Number.isFinite(Date.parse(published)) ? new Date(published).toISOString() : ''
    if (!videoId || !title || !iso) return null
    return logic.buildLatestItem('youtube', videoId, title, iso, cover)
  }).filter(Boolean)
}

/** 带超时的纯文本拉取；只拿 RSS XML，绝不下载媒体资源 */
async function fetchXml(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'lingua-buddy-culture-sync/1.0', Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return await res.text()
  } finally {
    clearTimeout(timer)
  }
}

/* ---------------- 主流程 ---------------- */

async function readPrevious() {
  try {
    const parsed = JSON.parse(await readFile(OUT, 'utf8'))
    const items = Array.isArray(parsed?.items) ? parsed.items.filter(LOGIC_VALIDATOR) : []
    return items
  } catch {
    return []
  }
}

let LOGIC_VALIDATOR = () => true

async function main() {
  const logic = await loadLogic()
  LOGIC_VALIDATOR = logic.isValidLatestItem
  const previous = await readPrevious()

  let incoming = []
  const failures = []
  if (MOCK) {
    // --mock-cycle=N 把演示日期整体后移 N 天，用来演练「新条目顶掉最旧的」
    const cycle = Math.max(0, Number(argv.get('mock-cycle') || 0) || 0)
    const base = new Date(Date.parse('2026-11-20T12:00:00Z') + cycle * 24 * 3600 * 1000)
    incoming = logic.makeMockLatest(base).slice(0, LIMIT)
    console.log(`[mock] 使用项目内已核实的官方 ID，取 ${incoming.length} 条演示条目${cycle ? `（第 ${cycle} 轮）` : ''}`)
  } else {
    for (const [label, url, parser] of [
      ['TED RSS', TED_RSS, parseTedRss],
      ['YouTube RSS', YT_RSS, parseYouTubeAtom],
    ]) {
      try {
        const xml = await fetchXml(url)
        const got = parser(xml, logic)
        console.log(`[${label}] 拉取到 ${got.length} 条合规条目`)
        incoming.push(...got)
      } catch (err) {
        failures.push(`${label}: ${err instanceof Error ? err.message : String(err)}`)
        console.warn(`[${label}] 拉取失败：${failures.at(-1)}`)
      }
    }
  }

  // 失败不覆盖：一个源都没拿到就保持旧 JSON 原样，前端继续展示旧 20 条
  if (!incoming.length && !MOCK) {
    console.warn('本次没有任何新条目，跳过写入；旧列表保持不变。')
    console.log(failures.length ? `失败原因：${failures.join(' | ')}` : '')
    return
  }

  // 空库首次同步：全部条目都是「初始库」，不该被 maxNew=10 截断成 10 条
  const rolled = previous.length === 0
    ? logic.rollLatest([], incoming, logic.LATEST_KEEP, incoming.length)
    : logic.rollLatest(previous, incoming)
  const payload = {
    schemaVersion: logic.LATEST_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    mode: MOCK ? 'mock' : 'live',
    sourceNote: MOCK
      ? '本地演练数据：视频 ID 全部取自项目内已核实的官方页面；日期为确定性演示值。'
      : `TED 官方 RSS + VOA Learning English 官方频道 RSS；频道 ID ${VOA_CHANNEL_ID}（可用 CULTURE_VOA_CHANNEL_ID 覆盖）。仅元数据，不含视频文件与加密直链。`,
    items: rolled.items,
  }
  console.log(`滚动结果：新增 ${rolled.added.length} 条，淘汰 ${rolled.removed.length} 条，保留 ${rolled.items.length} 条`)

  if (DRY) {
    console.log(JSON.stringify(payload.items.map((i) => i.id), null, 2))
    return
  }
  await mkdir(path.dirname(OUT), { recursive: true })
  const tmp = `${OUT}.tmp`
  await writeFile(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  await rename(tmp, OUT)
  console.log(`已写入 ${path.relative(ROOT, OUT)}`)
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
