#!/usr/bin/env node
/**
 * [阶段 1 + 真实数据落地] 离线词库包数据管道
 * ------------------------------------------------------------------
 * 读取 GitHub 原始词库 + 项目内老词库 → 统一 schema → 每个 (语言, CEFR 等级) 聚合为
 * 一个整级大包（不再对外暴露第 N 片）→ 生成 .jsonl.pkg + manifest.json + attribution.json。
 *
 * 用法：
 *   node scripts/build-offline-packs.mjs --limit=50        # 每级极小测试包（测试入口保留，永不删除）
 *   node scripts/build-offline-packs.mjs --level=A1        # 只生成 A1 全量
 *   node scripts/build-offline-packs.mjs                   # 全量：word-atlas 优先 + 老词库补缺，每级一个整包
 *   node scripts/build-offline-packs.mjs --test-source=cefr|carryword   # 旧测试源，独立包不混正式包
 *
 * 主源：designfuchen/word-atlas（词光，data/word-atlas.json，CC BY 4.0，7298 雅思词含中英释义/IPA/例句）
 * 补缺源：项目自写老词库 7 个 CEFR/雅思分级词库（302 词）+ 俄语 A1/A2（127 词，含 RU_A2_EXTRA）。
 *         去重键 `${lang}:${lemmaNormalized}`，主源先入；老词库只在主源没有该词形时补一条。
 *         补缺词条的 tags 带 legacy:<deckId>，source/license 如实写项目自写，不冒充 CC BY 4.0。
 * 旧源保留为显式测试源：kamronsaparbaev/cefr-dataset（授权不明，--test-source=cefr）、carryword（MIT）
 * 未纳入：china_track 两个「场景表达」词包（内容是整句口语，不是单词，进五步拼写闭环会失真）。
 *
 * 统一 schema（每条一行 JSONL）：
 * { id, lemma, lemmaNormalized, lang, pos, ipaOrStress,
 *   senses:[{def, defEn, examples}], level, freq, tags, media?, source, license }
 *
 * 合规：只读取明确许可的开源源；不抓商业词典；来源与许可写入 attribution.json。
 * 注意：本脚本只产出静态资源到 public/offline-packs/，不进 JS chunk、不进 PWA precache。
 */
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'

const require = createRequire(import.meta.url)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, 'public', 'offline-packs')
const MAX_PER_PACK = 200
const GITHUB_UA = 'lingua-buddy-offline-pack-builder/1.0'

const argv = new Map(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, '').split('=')
  return [k, v.join('=') || '1']
}))
const LIMIT = Number(argv.get('limit') || 0) || 0
const ONLY_LEVEL = (argv.get('level') || '').toUpperCase()
const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']

/* ---------------- 工具 ---------------- */

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const pad = (n) => String(n).padStart(6, '0')
const norm = (s) => String(s || '').normalize('NFC').toLowerCase().trim()

function chunk(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/** 从 GitHub contents API 读 JSON（base64），带 UA 避免 403 */
async function fetchGithubJson(repo, filePath, branch = 'main') {
  const url = `https://api.github.com/repos/${repo}/contents/${filePath}?ref=${branch}`
  const res = await fetch(url, { headers: { 'User-Agent': GITHUB_UA, Accept: 'application/vnd.github+json' } })
  if (!res.ok) throw new Error(`GitHub API ${res.status} ${url}`)
  const meta = await res.json()
  const text = Buffer.from(meta.content.replace(/\s/g, ''), 'base64').toString('utf8')
  return JSON.parse(text)
}

/** 大文件（>1MB）contents API 不给 content：从 git tree 取 blob sha，再取 base64 */
async function fetchGithubBlobJson(repo, filePath, branch = 'main') {
  const headers = { 'User-Agent': GITHUB_UA, Accept: 'application/vnd.github+json' }
  const treeRes = await fetch(`https://api.github.com/repos/${repo}/git/trees/${branch}?recursive=0`, { headers })
  if (!treeRes.ok) throw new Error(`git tree API ${treeRes.status}`)
  const tree = await treeRes.json()
  const node = (tree.tree || []).find((n) => n.path === filePath)
  if (!node?.sha) throw new Error(`blob not found: ${filePath}`)
  const blobRes = await fetch(`https://api.github.com/repos/${repo}/git/blobs/${node.sha}`, { headers })
  if (!blobRes.ok) throw new Error(`blob API ${blobRes.status}`)
  const blob = await blobRes.json()
  return Buffer.from(blob.content.replace(/\s/g, ''), 'base64').toString('utf8')
}

/** 极简 RFC4180 CSV 行解析：处理引号内逗号与双引号转义 */
function parseCsvLine(line) {
  const out = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++ } else quoted = !quoted
      continue
    }
    if (c === ',' && !quoted) { out.push(cur); cur = ''; continue }
    cur += c
  }
  out.push(cur)
  return out
}

/** 用 esbuild 把项目内 TS 词库打成临时 cjs 后读取整个模块（与 smoke.mjs 同一模式） */
async function loadLocalTs(relPath) {
  const esbuild = require(path.join(ROOT, 'node_modules', 'esbuild'))
  const outfile = path.join(tmpdir(), `__lb_pack_${Date.now()}_${Math.random().toString(36).slice(2)}.cjs`)
  await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
  })
  return require(outfile)
}

/* ---------------- 去重登记表：主源优先，老词库只补缺 ---------------- */

function makeRegistry() {
  /** Map<`${lang}:${lemmaNormalized}`, { level, entry, priority }> */
  const seen = new Map()
  return {
    seen,
    /**
     * @returns 'primary' | 'filled' | 'skipped'
     *   primary 先入；同键的老词库条目直接 skipped；老词库独有词形才 filled。
     */
    offer(entry, priority) {
      const key = `${entry.lang}:${norm(entry.lemmaNormalized || entry.lemma)}`
      if (!key || key === ':') return 'skipped'
      if (seen.has(key)) return 'skipped'
      seen.set(key, { level: entry.level, entry, priority })
      return priority === 'primary' ? 'primary' : 'filled'
    },
    values() { return seen.values() },
  }
}

/* ---------------- 源适配器：英语（carryword/english-vocabulary, MIT，仅测试源） ---------------- */
// 真实结构：{ word, sense, pos, definition, level:1|2|3, synonyms[], verified, note }
// level 1/2/3 = beginner/intermediate/advanced → 近似映射 A1/B1/C1（非严格 CEFR，需在署名中说明）

function mapEnglish(e, idx) {
  const levelMap = { 1: 'A1', 2: 'B1', 3: 'C1' }
  return {
    id: `en-${pad(idx)}`,
    lemma: e.word,
    lemmaNormalized: norm(e.word),
    lang: 'en',
    pos: e.pos || '',
    ipaOrStress: '',
    senses: [{ def: e.definition || '', examples: [] }],
    level: levelMap[e.level] || 'B1',
    freq: 0,
    tags: [...(e.synonyms || []).slice(0, 3), 'synonym-thesaurus', 'def-en-fallback'],
    source: 'carryword/english-vocabulary',
    license: 'MIT',
  }
}

/* ---------------- 源适配器：英语测试源（cefr-dataset，授权不明，仅 --test-source=cefr） ---------------- */
// CSV: Word, CEFR, Definition, Synonyms（引号包裹、逗号分隔）

function mapCefr(row, idx, level) {
  const synonyms = (row[3] || '').split(',').map((s) => s.trim()).filter(Boolean)
  return {
    id: `en-${level.toLowerCase()}-${pad(idx)}`,
    lemma: row[0],
    lemmaNormalized: norm(row[0]),
    lang: 'en',
    pos: '',
    ipaOrStress: '',
    senses: [{ def: row[2] || '', examples: [] }],
    level,
    freq: 0,
    tags: ['cefr-dataset', ...synonyms.slice(0, 5)],
    synonyms: synonyms.slice(0, 5),
    source: 'kamronsaparbaev/cefr-dataset',
    license: 'WordNet-derived (see attribution)',
  }
}

/* ---------------- 源适配器：英语主源（word-atlas 词光, CC BY 4.0） ---------------- */
// 结构：{ id, w, uk, us, senses:[{pos,zh,en}], ex:[{en,zh}], col[], fam[], syn[], ant[], tip, cefr, topic, note }
// - def 用 senses[0].zh（中文释义），en 定义写进 senses[0].en 供双语展示
// - ipaOrStress 取英式 uk（去掉斜杠），美式 us 放入 tags
// - examples 用 ex[0] 的中英对照；同义词 syn 进 tags/synonyms

function mapWordAtlas(e, idx) {
  const sense = e.senses?.[0] || {}
  const ex0 = e.ex?.[0]
  const examples = ex0 ? [`${ex0.en} — ${ex0.zh}`] : []
  const level = String(e.cefr || 'B1').toUpperCase()
  const synonyms = [...(e.syn || [])].slice(0, 5)
  return {
    id: `en-atlas-${pad(idx)}`,
    lemma: e.w,
    lemmaNormalized: norm(e.w),
    lang: 'en',
    pos: sense.pos || '',
    ipaOrStress: String(e.uk || e.us || '').replace(/^\/|\/$/g, ''),
    senses: [{
      def: sense.zh || sense.en || '',
      defEn: sense.en || '',
      examples,
    }],
    level,
    freq: 0,
    tags: ['word-atlas', `topic:${e.topic || ''}`, ...(e.us ? [`us:${e.us}`] : []), ...synonyms],
    synonyms,
    tip: e.tip || '',
    media: { id: e.id, hasIllustration: true },
    source: 'designfuchen/word-atlas',
    license: 'CC BY 4.0',
  }
}

/* ---------------- 源适配器：项目自写老词库（补缺源） ---------------- */
// WordEntry 已带 cefr（英语）/ level（俄语），直接保留，绝不按 deck 猜测等级。
// - 英语 7 库：junior_3500 / senior_5000 / cet4 / cet6 / ielts_55 / ielts_65 / ielts_75
// - 俄语 2 库：ru_a1 / ru_a2（RU_A1_SEED 与 RU_A2_SEED 都已含 *_EXTRA，共 127 词）
// - china_track 两包是整句口语表达（如 "Sorry, could you repeat that?"），不是单词，
//   不纳入词库包；否则 WordSession 的拼写判题与词形归一都会失真。

function mapLegacySeed(w, idx, deckId, lang) {
  const level = String(lang === 'ru' ? (w.level || w.cefr || 'A1') : (w.cefr || 'B1')).toUpperCase()
  return {
    id: `legacy-${lang}-${pad(idx)}`,
    lemma: w.word,
    lemmaNormalized: norm(w.word),
    lang,
    pos: w.pos || '',
    ipaOrStress: String(lang === 'ru' ? (w.wordAccented || w.phonetic || '') : (w.phonetic || ''))
      .replace(/^\/|\/$/g, ''),
    senses: [{
      def: w.meaningZh || '',
      defEn: w.meaningEn || '',
      examples: (w.examples || []).slice(0, 2),
    }],
    level,
    freq: 0,
    tags: ['legacy-fill', `legacy:${deckId}`],
    tip: w.pronunciationTip || '',
    source: 'lingua-buddy/wordLabSeeds',
    license: 'self-authored',
  }
}

/**
 * 老词库定义：[相对路径, 导出名, deckId, 语言, 展示名, UI 分组, 等级]
 * - 分级直接取词条自身的 cefr/level（补缺用），展示等级取 DECK_META 的主档（专属包用）
 * - 展示名/分组把旧界面「四级核心 / 雅思 5.5」平移到离线包体系，用户不需要重新认词库
 */
const LEGACY_SEEDS = [
  ['src/data/wordDecks/junior3500.ts', 'JUNIOR_3500_SEED', 'junior_3500', 'en', '初中 3500', 'CEFR', 'A2'],
  ['src/data/wordDecks/senior5000.ts', 'SENIOR_5000_SEED', 'senior_5000', 'en', '高中 5000', 'CEFR', 'B1'],
  ['src/data/wordDecks/cet4.ts', 'CET4_SEED', 'cet4', 'en', '四级核心', 'CET', 'B2'],
  ['src/data/wordDecks/cet6.ts', 'CET6_SEED', 'cet6', 'en', '六级核心', 'CET', 'B2'],
  ['src/data/wordDecks/ielts55.ts', 'IELTS55_SEED', 'ielts_55', 'en', '雅思 5.5', 'IELTS', 'B1'],
  ['src/data/wordDecks/ielts65.ts', 'IELTS65_SEED', 'ielts_65', 'en', '雅思 6.5', 'IELTS', 'B2'],
  ['src/data/wordDecks/ielts75.ts', 'IELTS75_SEED', 'ielts_75', 'en', '雅思 7.5', 'IELTS', 'C1'],
  ['src/data/wordDecks/russianDecks.ts', 'RU_A1_SEED', 'ru_a1', 'ru', '俄语 ТРКИ A1', 'ТРКИ', 'A1'],
  ['src/data/wordDecks/russianDecks.ts', 'RU_A2_SEED', 'ru_a2', 'ru', '俄语 ТРКИ A2', 'ТРКИ', 'A2'],
]

/* ---------------- 打包输出 ---------------- */

async function emitPack(id, lang, level, entries, extra = {}) {
  const jsonl = entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
  const raw = Buffer.from(jsonl, 'utf8')
  const gz = gzipSync(raw, { level: 9 })
  // 后缀刻意用 .pkg 而不是 .gz：静态服务器（vite preview / Netlify）会对 *.gz
  // 自动回 Content-Encoding: gzip，fetch 拿到的是已解压体，Range 分片与二次解压都会错。
  await writeFile(path.join(OUT_DIR, `${id}.jsonl.pkg`), gz)
  return {
    id, lang, level, count: entries.length,
    file: `${id}.jsonl.pkg`,
    bytes: gz.length,
    rawBytes: raw.length,
    sha256: sha256(gz),
    /** 服务器若自动解压，前端可改用未压缩字节的哈希校验 */
    rawSha256: sha256(raw),
    ...extra,
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const packages = []
  const notes = []
  const registry = makeRegistry()
  const stats = { primary: 0, legacyTotal: 0, legacyFilled: 0, legacySkipped: 0 }
  const sourceStats = {}
  /** 老词库专属包的词条，独立于「补缺」登记表：每个旧 deck 原样成包，保证旧名字有真实包可下载 */
  const legacyDeckPacks = []

  // ---- 1. 英语主源：word-atlas 词光（CC BY 4.0，按 CEFR 分组，先入登记表） ----
  try {
    const json = await fetchGithubBlobJson('designfuchen/word-atlas', 'data/word-atlas.json', 'main')
    const arr = JSON.parse(json)
    if (!Array.isArray(arr)) throw new Error('word-atlas.json 非数组')
    for (const e of arr) {
      const level = String(e.cefr || '').toUpperCase()
      if (!CEFR_LEVELS.includes(level)) continue
      const result = registry.offer(mapWordAtlas(e, stats.primary), 'primary')
      if (result === 'primary') stats.primary++
    }
    notes.push(`word-atlas 主源：${arr.length} 条 → 入表 ${stats.primary} 条（CC BY 4.0，优先保留）`)
  } catch (err) {
    console.error('[offline-packs] 英语主源失败：', err.message)
    process.exitCode = 1
  }

  // ---- 2. 项目自写老词库：只补主源没有的词形；分级保留词条自带 cefr/level ----
  try {
    for (const [relPath, exportName, deckId, lang, title, band, deckLevel] of LEGACY_SEEDS) {
      const mod = await loadLocalTs(relPath)
      const seeds = mod[exportName]
      if (!Array.isArray(seeds)) throw new Error(`${relPath}#${exportName} 非数组`)
      let filled = 0
      let skipped = 0
      const deckEntries = []
      for (const w of seeds) {
        stats.legacyTotal++
        const entry = mapLegacySeed(w, stats.legacyTotal, deckId, lang)
        deckEntries.push(entry)
        const result = registry.offer(entry, 'legacy')
        if (result === 'filled') { filled++; stats.legacyFilled++ } else { skipped++; stats.legacySkipped++ }
      }
      const byLevel = {}
      for (const w of seeds) {
        const lv = String(lang === 'ru' ? (w.level || w.cefr || 'A1') : (w.cefr || 'B1')).toUpperCase()
        byLevel[lv] = (byLevel[lv] || 0) + 1
      }
      sourceStats[deckId] = { total: seeds.length, filled, skipped, byLevel }
      legacyDeckPacks.push({ deckId, lang, level: deckLevel, title, band, entries: deckEntries })
    }
    notes.push(`老词库补缺：扫描 ${stats.legacyTotal} 条 → 补入 ${stats.legacyFilled} 条，主源已有 ${stats.legacySkipped} 条跳过`)
  } catch (err) {
    console.error('[offline-packs] 老词库补缺失败：', err.message)
    process.exitCode = 1
  }

  // ---- 3. 按 (lang, level) 聚合成【一个整级大包】；不再对外暴露第 N 片 ----
  // 单包 gzip 后约 0.15–0.4 MB（原文 0.5–1.3 MB），远低于用户给的 1–2 MB 上限；
  // 把 200 词碎片在构建期合并，UI 只显示一级一张卡，点击一次下载整级。
  const groups = new Map()
  for (const { level, entry } of registry.values()) {
    if (!CEFR_LEVELS.includes(level)) continue
    if (ONLY_LEVEL && level !== ONLY_LEVEL) continue
    const key = `${entry.lang}:${level}`
    const list = groups.get(key) || []
    list.push(entry)
    groups.set(key, list)
  }
  for (const [key, list] of [...groups.entries()]) {
    list.sort((a, b) => a.lemmaNormalized.localeCompare(b.lemmaNormalized))
    const [lang, level] = key.split(':')
    const picked = LIMIT ? list.slice(0, LIMIT) : list
    if (!picked.length) continue
    const id = `${lang}-${level.toLowerCase()}${LIMIT ? '-test' : ''}`
    packages.push(await emitPack(id, lang, level, picked, {
      kind: 'cefr',
      title: `${lang === 'ru' ? '俄语 ' : ''}${level} 核心扩展包`,
      band: 'CEFR',
      /** 供 UI 说明「由 N 个原 200 词分片合并」，不再展示第 N 片 */
      shardsMerged: Math.ceil(picked.length / MAX_PER_PACK),
    }))
    notes.push(`${lang.toUpperCase()} ${level}：合并 ${list.length} 条 → ${picked.length} 条 → 1 个整级包（原 ${Math.ceil(picked.length / MAX_PER_PACK)} 片）${LIMIT ? '（--limit 测试截断）' : ''}`)
  }

  // ---- 3b. 老词库专属包：旧界面名字原样成为可下载包，数据由本脚本切分成 .jsonl.gz ----
  // 与 CEFR 包并存的「策展视图」：同一词形可能同时出现在两种包里（一个按等级、一个按教材），
  // 去重只在 CEFR 主集合内保证；专属包带 kind='legacy' + legacyDeck 供 UI 分组和冒烟核对。
  for (const { deckId, lang, level, title, band, entries } of legacyDeckPacks) {
    if (ONLY_LEVEL && level !== ONLY_LEVEL) continue
    const picked = LIMIT ? entries.slice(0, LIMIT) : entries
    if (!picked.length) continue
    for (const [i, batch] of chunk(picked, MAX_PER_PACK).entries()) {
      const id = `pack-${deckId}${picked.length > MAX_PER_PACK ? `-${i + 1}` : ''}`
      packages.push(await emitPack(id, lang, level, batch, {
        kind: 'legacy', title, band, legacyDeck: deckId,
      }))
    }
  }
  notes.push(`老词库专属包：${legacyDeckPacks.length} 个（7 英语 + 2 俄语），旧界面名称平移为可下载包`)

  // ---- 4. 旧测试源（显式 --test-source，独立包，不与正式包混） ----
  if (argv.get('test-source') === 'cefr') {
    const csv = await fetchGithubBlobJson('kamronsaparbaev/cefr-dataset', 'cefr_mega_dataset.csv', 'main')
    const lines = csv.split(/\r?\n/)
    if (!/^Word,CEFR,Definition,Synonyms/.test(lines[0] || '')) throw new Error('CSV 表头不符')
    const byLevel = Object.fromEntries(CEFR_LEVELS.map((l) => [l, []]))
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue
      const row = parseCsvLine(lines[i])
      const level = String(row[1] || '').toUpperCase()
      if (byLevel[level]) byLevel[level].push(row)
    }
    const levels = ONLY_LEVEL ? [ONLY_LEVEL] : CEFR_LEVELS
    for (const level of levels) {
      const all = byLevel[level]
      const picked = LIMIT ? all.slice(0, LIMIT) : all
      if (!picked.length) continue
      for (const [i, batch] of chunk(picked, MAX_PER_PACK).entries()) {
        const id = `en-cefr-${level.toLowerCase()}-test${i + 1}`
        packages.push(await emitPack(id, 'en', level, batch.map((r, k) => mapCefr(r, i * MAX_PER_PACK + k, level))))
      }
      notes.push(`cefr 测试源 ${level}：${all.length} → ${picked.length} 条`)
    }
  }
  if (argv.get('test-source') === 'carryword') {
    const data = await fetchGithubJson('carryword/english-vocabulary', 'data/en-synonym-thesaurus.json', 'main')
    const picked = LIMIT ? data.entries.slice(0, LIMIT) : data.entries
    for (const [i, batch] of chunk(picked, MAX_PER_PACK).entries()) {
      const id = `en-carryword-test${picked.length > MAX_PER_PACK ? `-${i + 1}` : ''}`
      packages.push(await emitPack(id, 'en', 'B1', batch.map(mapEnglish)))
    }
    notes.push(`carryword 测试源：${data.entries.length} → ${picked.length} 条`)
  }

  const manifest = {
    manifestVersion: 1,
    generatedAt: new Date().toISOString(),
    maxWordsPerPack: MAX_PER_PACK,
    encoding: 'JSONL + gzip (one entry per line)',
    queryIndex: 'lemmaNormalized + lang',
    /** 数据落地统计：主源优先 + 老词库补缺的可核验数字 */
    stats: { ...stats, legacyPacks: legacyDeckPacks.length, byDeck: sourceStats },
    packages,
  }
  await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

  // 全量构建时清掉历史碎片与旧 .gz：只删本脚本生成的包扩展名，manifest 引用的一个不动。
  // --limit / --level / --test-source 模式不清，避免把别的构建产物误删。
  if (!LIMIT && !ONLY_LEVEL && !argv.has('test-source')) {
    const keep = new Set(packages.map((p) => p.file))
    let removed = 0
    for (const file of await readdir(OUT_DIR)) {
      if (/\.jsonl\.(pkg|gz)$/.test(file) && !keep.has(file)) {
        await unlink(path.join(OUT_DIR, file))
        removed++
      }
    }
    if (removed) notes.push(`清理历史碎片/旧 .gz：${removed} 个文件（manifest 引用包保持不动）`)
  }

  const attribution = {
    generatedAt: new Date().toISOString(),
    sources: [
      {
        id: 'designfuchen/word-atlas',
        name: 'Word Atlas contributors (词光)',
        url: 'https://github.com/designfuchen/word-atlas',
        license: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        contentLicenseUrl: 'https://github.com/designfuchen/word-atlas/blob/main/CONTENT_LICENSE.md',
        modifications: '从 data/word-atlas.json 提取 w/uk/us/senses/ex/syn/cefr/topic；按 CEFR（A1–C2）分组切片，每包 ≤200 词；中文释义取 senses[0].zh，英文释义存 senses[0].defEn；IPA 取英式 uk（去斜杠），美式存 tags；例句取 ex[0] 中英对照；同义词 syn 写入 tags/synonyms。作为主源优先入表：同一 lang+lemmaNormalized 只保留主源版本，老词库仅在缺词时补入。未修改原释义文本，仅做字段映射与切片。',
        attribution: 'Word Atlas contributors (词光) — CC BY 4.0 — https://github.com/designfuchen/word-atlas',
      },
      {
        id: 'lingua-buddy/wordLabSeeds',
        name: 'LinguaBuddy 老词库（项目自写）',
        url: 'local://src/data/wordDecks/',
        license: 'self-authored',
        licenseUrl: '',
        modifications: `补缺源 + 老词库专属包：7 个英语 CEFR/雅思分级词库与俄语 A1/A2（含 RU_A1_EXTRA/RU_A2_EXTRA）按词条自带 cefr/level 归档，仅在 word-atlas 无同形词时写入；tags 带 legacy:<deckId> 便于溯源。本次补入 ${stats.legacyFilled} 条，跳过 ${stats.legacySkipped} 条；另外按旧界面名称原样生成 ${legacyDeckPacks.length} 个策展包（四级核心 / 雅思 5.5 / 俄语 A1…），每条词条与 CEFR 包同源同 schema，供词场首页按教材下载学习。china_track 两个场景表达包不纳入（整句口语不是单词，不进拼写闭环）。`,
      },
      {
        id: 'carryword/english-vocabulary',
        url: 'https://github.com/carryword/english-vocabulary',
        license: 'MIT',
        licenseUrl: 'https://github.com/carryword/english-vocabulary/blob/main/LICENSE',
        modifications: '测试用例保留：同义词词林 2138 条；仅 --test-source=carryword 时生成，不与主源混包。',
      },
      {
        id: 'lingua-buddy/russianDecks',
        url: 'local://src/data/wordDecks/russianDecks.ts',
        license: 'self-authored',
        licenseUrl: '',
        modifications: '俄语词条来自项目自写 RU_A1_SEED / RU_A2_SEED（含 EXTRA）；lemmaNormalized 去重音，ipaOrStress 保留重音写法。',
      },
      {
        id: 'Badestrand/russian-dictionary',
        name: 'OpenRussian.org dictionary contributors',
        url: 'https://github.com/Badestrand/russian-dictionary',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        contentLicenseUrl: 'https://github.com/akinakkusru-max/russian-word-mcp/blob/main/DATA_LICENSE.md',
        modifications: '独立清单 offline-packs/ru/manifest.json 由 scripts/parse-ru-dictionary.js 生成；从 dictionary.json.gz 提取 w/pos/en/f/i，保留源重音与变位，英文释义兜底，按上游顺序近似分 A1–C2。本脚本不生成也不覆盖该独立清单。',
        attribution: 'OpenRussian.org dictionary via Badestrand/russian-dictionary — CC BY-SA 4.0',
      },
    ],
    excluded: [
      {
        id: 'kamronsaparbaev/cefr-dataset',
        url: 'https://github.com/kamronsaparbaev/cefr-dataset',
        license: 'license:null（仓库未声明许可）',
        reason: 'Definition 源自 WordNet 但数据集本身无明确 LICENSE；用户已决定授权不明数据不用于正式项目。仅保留 --test-source=cefr 显式测试入口，不进入默认包。',
      },
      {
        id: 'bivex/aot',
        url: 'https://github.com/bivex/aot',
        license: 'LGPL-2.1',
        reason: '该仓库为 fork，俄语词表位于 submodule（C++ 二进制 .mrd），Node 无法直接读取；且 LGPL-2.1 非 CC/公版，与项目「只允许 CC 许可或公版数据源」契约冲突，故阶段 1 不纳入。',
      },
    ],
  }
  await writeFile(path.join(OUT_DIR, 'attribution.json'), JSON.stringify(attribution, null, 2) + '\n')

  console.log('[offline-packs] 输出目录:', path.relative(ROOT, OUT_DIR))
  notes.forEach((n) => console.log('  ·', n))
  for (const p of packages) {
    console.log(`  ✓ ${p.file}  ${p.count} 词  ${p.bytes}B / ${p.rawBytes}B  sha256=${p.sha256.slice(0, 12)}…`)
  }
  console.log(`[offline-packs] 共 ${packages.length} 包，主源 ${stats.primary} 条 + 老词库补缺 ${stats.legacyFilled} 条`)
  console.log('[offline-packs] 生成 manifest.json + attribution.json 完成')
}

await main()
