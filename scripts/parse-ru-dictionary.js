/**
 * parse-ru-dictionary.js — OpenRussian 词典 → LinguaBuddy 俄语离线包
 * ------------------------------------------------------------------
 * 数据源：akinakkusru-max/russian-word-mcp 的 data/dictionary.json.gz
 *   底层：Badestrand/russian-dictionary（OpenRussian.org 导出）
 *   许可：词典数据 CC BY-SA 4.0；MCP 项目代码 MIT
 *
 * 合规：
 * - 只读取 w / pos / en / f / i 五个字段，不做任何第三方解析搬运；
 * - 英文翻译先兜底中文释义，中文映射通过 --zh-map 显式注入（预留接口）；
 * - 变位形式（f，54 个槽位 / 约 72.8 万形式）作为 forms 挂在词条上，供
 *   S3 字母方块拼写与词典查询使用；
 * - 每个包双哈希（sha256 压缩后 / rawSha256 解压后），署名写进 attribution.json。
 *
 * 用法：
 *   node scripts/parse-ru-dictionary.js --inspect
 *   node scripts/parse-ru-dictionary.js --input .cache/dictionary.json.gz --dry-run
 *   node scripts/parse-ru-dictionary.js --input .cache/dictionary.json.gz
 *   node scripts/parse-ru-dictionary.js --zh-map .cache/ru-zh.json   # 中文释义接口
 *
 * 纯函数全部导出，smoke.mjs 用内存样例直测，不依赖 34MB 源数据。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_INPUT = path.resolve(ROOT, '..', '.cache', 'dictionary.json.gz')
const DEFAULT_OUT = path.join(ROOT, 'public', 'offline-packs', 'ru')
const MAX_PACK_BYTES = 2 * 1024 * 1024

const SOURCE_ID = 'Badestrand/russian-dictionary'
const SOURCE_URL = 'https://github.com/Badestrand/russian-dictionary'
const MCP_URL = 'https://github.com/akinakkusru-max/russian-word-mcp'
const DATA_LICENSE = 'CC BY-SA 4.0'
const LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/'
const ATTRIBUTION = 'OpenRussian.org dictionary via Badestrand/russian-dictionary — CC BY-SA 4.0'

/** OpenRussian pos → 词场 pos（与现有 ru_a1/ru_a2 种子一致用中文） */
export const POS_ZH = Object.freeze({ noun: '名词', verb: '动词', adjective: '形容词', other: '其他' })

/** 上游顺序近似频率分档（源数据未带 CEFR / freq 字段，不冒充官方分级） */
export const LEVEL_BANDS = Object.freeze([
  { level: 'A1', from: 0, to: 3000 },
  { level: 'A2', from: 3000, to: 8000 },
  { level: 'B1', from: 8000, to: 18000 },
  { level: 'B2', from: 18000, to: 30000 },
  { level: 'C1', from: 30000, to: 43000 },
  { level: 'C2', from: 43000, to: Number.MAX_SAFE_INTEGER },
])

const COMBINING_STRESS = /[\u0301\u0300\u0306\u0308]/g

/** 去组合重音符号（保留 ё：它是独立字母，影响词义，不可折叠为 е） */
export function stripStress(s) {
  return String(s || '').normalize('NFC').replace(COMBINING_STRESS, '').toLowerCase().trim()
}

/** 该词形是否带重音标记（U+0301 尖音 或 U+0300 重音） */
export function hasStressMark(s) {
  return /[\u0300\u0301]/.test(String(s || ''))
}

/** 从源数据读词条；只做白名单字段提取，绝不读解析/译文列（该文件本身也没有） */
export function parseDictionary(doc) {
  if (!doc || !Array.isArray(doc.lemmas)) throw new Error('词典结构无效：缺少 lemmas 数组')
  return {
    version: doc.version,
    source: doc.source,
    total: doc.lemmas.length,
    lemmas: doc.lemmas.map((x, index) => ({
      index,
      word: Array.isArray(x.w) && x.w.length ? x.w[0] : '',
      pos: String(x.pos || 'other'),
      en: String(x.en || ''),
      forms: x.f && typeof x.f === 'object' ? x.f : {},
      info: x.i && typeof x.i === 'object' ? x.i : {},
    })),
  }
}

/** 中文释义映射：默认空；调用方注入 { [lemmaNormalized]: zh } 或 translator 函数 */
let zhTranslator = null
export function setZhTranslator(fnOrMap) {
  if (typeof fnOrMap === 'function') zhTranslator = fnOrMap
  else if (fnOrMap && typeof fnOrMap === 'object') {
    const m = fnOrMap
    zhTranslator = (lemma, en) => m[stripStress(lemma)] || ''
  } else zhTranslator = null
}
export function clearZhTranslator() { zhTranslator = null }

export function levelForIndex(index) {
  const band = LEVEL_BANDS.find((b) => index >= b.from && index < b.to) || LEVEL_BANDS[LEVEL_BANDS.length - 1]
  return band.level
}

/** 单条 lemma → LexiconEntry（schema 与 src/services/offlinePackTypes.ts 一致） */
export function mapToLexiconEntry(raw, opts = {}) {
  const { packId = '', zhMap } = opts
  const word = String(raw.word || '')
  if (!word) return null
  const lemmaNormalized = stripStress(word)
  const defEn = raw.en || ''
  let defZh = ''
  if (zhMap && zhMap[lemmaNormalized]) defZh = zhMap[lemmaNormalized]
  else if (zhTranslator) defZh = String(zhTranslator(word, defEn) || '')
  // 无中文映射时英文兜底：def 与 defEn 都写英文，前端 meaningZh 不会空
  const def = defZh || defEn
  const senses = def ? [{ def, defEn, examples: [] }] : []
  const pos = POS_ZH[raw.pos] || POS_ZH.other
  const info = raw.info || {}
  const tags = ['openrussian', raw.pos]
  if (info.gender) tags.push(`gender:${info.gender}`)
  if (info.aspect) tags.push(`aspect:${info.aspect}`)
  if (info.animate) tags.push(`animate:${info.animate}`)
  if (info.partner) tags.push(`partner:${info.partner}`)
  if (info.indeclinable) tags.push('indeclinable')
  return {
    id: `ru-open-${raw.index}`,
    lemma: word,
    lemmaNormalized,
    lang: 'ru',
    pos,
    ipaOrStress: hasStressMark(word) ? word : '',
    senses,
    level: levelForIndex(raw.index),
    freq: 1000000 - raw.index,
    tags,
    source: `${SOURCE_ID} via ${MCP_URL}`,
    license: DATA_LICENSE,
    packId,
    // 变位形式：54 槽位、约 72.8 万形式；单独字段，查询/拼写时按 lemma 关联
    forms: raw.forms && Object.keys(raw.forms).length ? raw.forms : undefined,
  }
}

/**
 * 按 level 分组，再按 gzip 上限切片；跨包绝不重复。
 * 性能：不在每追加一条时就 gzip 全量（5.8 万词下是 O(n²)）；
 *      先用原始字节阈值（等价压缩率下界）预切，再对每片做一次 gzip 终检，
 *      超限时对单片递归二分，保证每片 gzip ≤ maxBytes。
 */
export function planSlices(entries, maxBytes = MAX_PACK_BYTES) {
  const byLevel = new Map()
  for (const e of entries) {
    const key = e.level || 'B1'
    if (!byLevel.has(key)) byLevel.set(key, [])
    byLevel.get(key).push(e)
  }
  const slices = []
  const lineOf = (e) => `${JSON.stringify(e)}\n`
  const gzOf = (body) => zlib.gzipSync(Buffer.from(body, 'utf8'), { level: 9 })
  // 俄语西里尔 JSONL 压缩率约 1/10；取 12 倍作预切阈值，留 20% 安全余量
  const rawThreshold = maxBytes * 12

  const emit = (level, list) => {
    if (!list.length) return
    const body = list.map(lineOf).join('')
    const gz = gzOf(body)
    if (gz.length <= maxBytes || list.length === 1) {
      slices.push({ level, records: list, body, gz })
      return
    }
    const mid = Math.ceil(list.length / 2)
    emit(level, list.slice(0, mid))
    emit(level, list.slice(mid))
  }

  for (const [level, list] of byLevel) {
    let bucket = []
    let bytes = 0
    for (const e of list) {
      const line = lineOf(e)
      if (bucket.length && bytes + Buffer.byteLength(line) > rawThreshold) {
        emit(level, bucket)
        // 关键：flush 后必须重置，否则后续包重复累积前面的记录
        bucket = []
        bytes = 0
      }
      bucket.push(e)
      bytes += Buffer.byteLength(line)
    }
    emit(level, bucket)
  }
  // 稳定 id：同 level 多片时追加 -2/-3，从 1 开始
  const seen = new Map()
  for (const s of slices) {
    const n = (seen.get(s.level) || 0) + 1
    seen.set(s.level, n)
    s.id = `ru-open-${s.level.toLowerCase()}${n > 1 ? `-${n}` : ''}`
  }
  return slices
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

function buildManifest(slices, inputInfo, generatedAt) {
  const packages = slices.map((s) => {
    return {
      id: s.id,
      // file 相对 PACK_DIR('offline-packs/')，必须带 ru/ 前缀，packUrl 才能拼对
      file: `ru/${s.id}.jsonl.pkg`,
      lang: 'ru',
      level: s.level,
      count: s.records.length,
      bytes: s.gz.length,
      // 下载校验在服务器自动解压时用 rawSha256，rawBytes 同步记录（PackManifestItem 必填）
      rawBytes: Buffer.byteLength(s.body, 'utf8'),
      sha256: sha256(s.gz),
      rawSha256: sha256(Buffer.from(s.body, 'utf8')),
      license: DATA_LICENSE,
      licenseUrl: LICENSE_URL,
      source: SOURCE_URL,
      sourceVersion: inputInfo.version ?? 1,
      attribution: ATTRIBUTION,
      kind: 'openrussian',
      formsIncluded: true,
    }
  })
  return {
    kind: 'openrussian',
    manifestVersion: 1,
    generatedAt,
    encoding: 'JSONL + gzip (one LexiconEntry per line)',
    maxPackBytes: MAX_PACK_BYTES,
    source: { id: SOURCE_ID, url: SOURCE_URL, mcpUrl: MCP_URL, license: DATA_LICENSE, licenseUrl: LICENSE_URL },
    stats: {
      totalLemmas: inputInfo.total,
      totalForms: inputInfo.lemmas.reduce((n, x) => n + Object.keys(x.forms || {}).length, 0),
      accentedLemmas: inputInfo.lemmas.filter((x) => hasStressMark(x.word)).length,
      exported: packages.reduce((n, p) => n + p.count, 0),
      levels: packages.map((p) => p.level),
    },
    packages,
  }
}

function buildAudit(entries, manifest) {
  return {
    generatedAt: manifest.generatedAt,
    source: SOURCE_URL,
    license: DATA_LICENSE,
    note: 'level 为上游顺序近似分档（源数据无 CEFR 字段），不是官方 CEFR 定级；freq 为顺序代理值。',
    total: entries.length,
    withStress: entries.filter((e) => e.ipaOrStress).length,
    withForms: entries.filter((e) => e.forms && Object.keys(e.forms).length).length,
    withEnglishDef: entries.filter((e) => e.senses.some((s) => s.defEn)).length,
    withChineseDef: entries.filter((e) => e.senses.some((s) => s.def && s.def !== s.defEn)).length,
    byLevel: manifest.stats.levels.reduce((o, l) => {
      o[l] = entries.filter((e) => e.level === l).length
      return o
    }, {}),
    zeroSense: entries.filter((e) => !e.senses.length).length,
  }
}

function buildAttribution(generatedAt) {
  return {
    generatedAt,
    sources: [{
      id: SOURCE_ID,
      name: 'OpenRussian.org dictionary contributors',
      url: SOURCE_URL,
      license: DATA_LICENSE,
      licenseUrl: LICENSE_URL,
      contentLicenseUrl: `${MCP_URL}/blob/main/DATA_LICENSE.md`,
      modifications: '从 data/dictionary.json.gz 的 lemmas 提取 w/pos/en/f/i；w 带重音写入 ipaOrStress 与 lemmaNormalized 去重复写入 lemmaNormalized；pos 映射中文；en 兜底 def；按上游顺序近似分 A1–C2 六档并切片，每包 ≤2MB；变位形式 f 原样写入 forms 字段供拼写与查词。未修改原释义文本。',
      attribution: ATTRIBUTION,
    }],
    excluded: [],
  }
}

function parseArgs(argv) {
  const m = new Map()
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) m.set(argv[i].slice(2), argv[i + 1]?.startsWith('--') ? true : (argv[i + 1] ?? true))
  }
  return m
}

async function readSource(file) {
  const buf = fs.readFileSync(file)
  const isGz = buf[0] === 0x1f && buf[1] === 0x8b
  return JSON.parse((isGz ? zlib.gunzipSync(buf) : buf).toString('utf8'))
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const input = path.resolve(String(args.get('input') || DEFAULT_INPUT))
  const out = path.resolve(String(args.get('out') || DEFAULT_OUT))
  if (!fs.existsSync(input)) {
    console.error(`[ru-dict] 找不到源数据：${input}\n请先下载 https://raw.githubusercontent.com/akinakkusru-max/russian-word-mcp/main/data/dictionary.json.gz`)
    process.exit(1)
  }
  const doc = await readSource(input)
  const info = parseDictionary(doc)

  if (args.has('inspect')) {
    console.log(JSON.stringify({
      input, source: info.source, version: info.version, total: info.total,
      pos: info.lemmas.reduce((o, x) => { o[x.pos] = (o[x.pos] || 0) + 1; return o }, {}),
      accented: info.accentedLemmas ?? info.lemmas.filter((x) => hasStressMark(x.word)).length,
      formCells: info.lemmas.reduce((n, x) => n + Object.keys(x.forms || {}).length, 0),
    }, null, 2))
    return
  }

  const zhMapPath = args.get('zh-map')
  if (typeof zhMapPath === 'string') {
    const zh = JSON.parse(fs.readFileSync(path.resolve(zhMapPath), 'utf8'))
    setZhTranslator(zh)
    console.log(`[ru-dict] 中文释义映射已加载：${Object.keys(zh).length} 条`)
  }
  const limit = Number(args.get('limit') || 0)
  const source = limit > 0 ? { ...info, lemmas: info.lemmas.slice(0, limit), total: limit } : info
  const entries = source.lemmas.map((x) => mapToLexiconEntry(x)).filter(Boolean)
  const generatedAt = new Date().toISOString()
  const slices = planSlices(entries)
  // packId 必须等切片 id 确定后回填：collectPackWords 按 packId 归属词条，
  // 删除包时也按 packId 连带清理，空 packId 会让词场读不到任何词。
  for (const s of slices) {
    for (const e of s.records) e.packId = s.id
    s.body = s.records.map((e) => `${JSON.stringify(e)}\n`).join('')
    s.gz = zlib.gzipSync(Buffer.from(s.body, 'utf8'), { level: 9 })
  }
  const manifest = buildManifest(slices, source, generatedAt)
  const audit = buildAudit(entries, manifest)

  console.log(`[ru-dict] 词条 ${entries.length} / 带重音 ${audit.withStress} / 带变位 ${audit.withForms} / 英文释义 ${audit.withEnglishDef} / 中文释义 ${audit.withChineseDef}`)
  for (const p of manifest.packages) console.log(`  ${p.id.padEnd(16)} ${String(p.count).padStart(6)} 词  ${String(p.bytes).padStart(8)} B  ${p.license}`)
  console.log(`[ru-dict] 单包上限 ${MAX_PACK_BYTES} B，最大 ${Math.max(...manifest.packages.map((p) => p.bytes))} B`)
  if (slices.reduce((n, s) => n + s.records.length, 0) !== entries.length) {
    throw new Error('切片总数与输入不一致（跨包重复或丢失）')
  }
  if (args.has('dry-run')) { console.log('[ru-dict] dry-run：不写文件'); return }

  fs.mkdirSync(out, { recursive: true })
  const byId = new Map(slices.map((s) => [s.id, s]))
  for (const p of manifest.packages) {
    const target = byId.get(p.id)
    if (!target) throw new Error(`找不到切片 ${p.id}`)
    fs.writeFileSync(path.join(out, path.basename(p.file)), target.gz)
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  fs.writeFileSync(path.join(out, 'attribution.json'), `${JSON.stringify(buildAttribution(generatedAt), null, 2)}\n`)
  fs.writeFileSync(path.join(out, 'audit.json'), `${JSON.stringify(audit, null, 2)}\n`)
  console.log(`[ru-dict] 已写入 ${out}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error('[ru-dict] 失败：', e); process.exit(1) })
}
