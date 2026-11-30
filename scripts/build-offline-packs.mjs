#!/usr/bin/env node
/**
 * [阶段 1] 离线词库包数据管道
 * ------------------------------------------------------------------
 * 读取 GitHub 原始词库 → 清洗为统一 schema → 按 ≤200 词切片 →
 * 生成 .jsonl.gz + manifest.json（SHA-256/大小/词数）+ attribution.json。
 *
 * 用法：
 *   node scripts/build-offline-packs.mjs --limit=50        # 每级极小测试包
 *   node scripts/build-offline-packs.mjs --level=A1        # 只生成 A1 全量
 *   node scripts/build-offline-packs.mjs                   # 主源全量 A1–C2 切片
 *
 * 主源：designfuchen/word-atlas（词光，data/word-atlas.json，CC BY 4.0，7298 雅思词含中英释义/IPA/例句）
 * 旧源保留为显式测试源：kamronsaparbaev/cefr-dataset（授权不明，--test-source=cefr）、carryword（MIT）
 * 俄语：阶段 1 仍用项目自写 russianDecks（bivex/aot 的 LGPL 与二进制形态库问题见 attribution）
 *
 * 统一 schema（每条一行 JSONL）：
 * { id, lemma, lemmaNormalized, lang, pos, ipaOrStress,
 *   senses:[{def, examples}], level, freq, tags, media?, source, license }
 *
 * 合规：只读取明确许可的开源源；不抓商业词典；来源与许可写入 attribution.json。
 * 注意：本脚本只产出静态资源到 public/offline-packs/，不进 JS chunk、不进 PWA precache。
 */
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdir, writeFile } from 'node:fs/promises'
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

/** 用 esbuild 把项目内 TS 词库打成临时 cjs 后读取（与 smoke.mjs 同一模式） */
async function loadLocalTs(relPath, exportName) {
  const esbuild = require(path.join(ROOT, 'node_modules', 'esbuild'))
  const outfile = path.join(tmpdir(), `__lb_pack_${Date.now()}.cjs`)
  await esbuild.build({
    entryPoints: [path.join(ROOT, relPath)],
    bundle: true, platform: 'node', format: 'cjs', outfile, logLevel: 'silent',
  })
  const mod = require(outfile)
  return mod[exportName]
}

/* ---------------- 源适配器：英语（carryword/english-vocabulary, MIT） ---------------- */
// 真实结构：{ word, sense, pos, definition, level:1|2|3, synonyms[], verified, note }
// level 1/2/3 = beginner/intermediate/advanced → 近似映射 A1/B1/C1（非严格 CEFR，需在署名中说明）

function mapEnglish(e, idx) {
  const levelMap = { 1: 'A1', 2: 'B1', 3: 'C1' }
  return {
    id: `en-${pad(idx)}`,
    lemma: e.word,
    lemmaNormalized: String(e.word).toLowerCase().trim(),
    lang: 'en',
    pos: e.pos || '',
    // 源数据无 IPA：留空，由阶段 2 的可选 media/TTS 兜底
    ipaOrStress: '',
    senses: [{ def: e.definition || '', examples: [] }],
    level: levelMap[e.level] || 'B1',
    freq: 0,
    tags: [...(e.synonyms || []).slice(0, 3), 'synonym-thesaurus', 'def-en-fallback'],
    source: 'carryword/english-vocabulary',
    license: 'MIT',
  }
}

/* ---------------- 源适配器：英语主源（cefr-dataset, WordNet 释义） ---------------- */
// CSV: Word, CEFR, Definition, Synonyms（引号包裹、逗号分隔）
// - 释义直接取 Definition 字段（WordNet 来源，需在 attribution 保留署名）
// - 同义词拆进 tags 与 synonyms 字段（统一 schema 用 tags，另加 synonyms 便于检索）

function mapCefr(row, idx, level) {
  const synonyms = (row[3] || '').split(',').map((s) => s.trim()).filter(Boolean)
  return {
    id: `en-${level.toLowerCase()}-${pad(idx)}`,
    lemma: row[0],
    lemmaNormalized: String(row[0]).toLowerCase().trim(),
    lang: 'en',
    // CSV 无词性/音标字段：留空，由阶段 2 的 TTS / media 兜底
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
    id: `en-${level.toLowerCase()}-${pad(idx)}`,
    lemma: e.w,
    lemmaNormalized: String(e.w).toLowerCase().trim(),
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

/* ---------------- 源适配器：俄语（阶段 1 降级方案） ---------------- */
// ⚠️ bivex/aot 为 LGPL-2.1 的 fork，词表在 submodule（C++ 二进制 .mrd），
//    无法用 Node 直接读取，且 LGPL 非 CC/公版，与项目契约冲突。
//    阶段 1 测试包改用项目内【自写】俄语词条（russianDecks，无第三方协议问题），
//    并在 attribution.json 的 excluded 中如实记录排除原因。
//    后续若用户提供可读取的 CC/公版俄语词源，只需替换本适配器。

function mapRussian(w, idx) {
  return {
    id: `ru-${pad(idx)}`,
    lemma: w.word,
    lemmaNormalized: String(w.word).toLowerCase().trim(),
    lang: 'ru',
    pos: w.pos || '',
    ipaOrStress: w.wordAccented || '',
    senses: [{ def: w.meaningZh || '', examples: (w.examples || []).slice(0, 1) }],
    level: w.level || 'A1',
    freq: 0,
    tags: [...(w.tags || []), 'project-self-authored'],
    source: 'lingua-buddy/russianDecks',
    license: 'self-authored',
  }
}

/* ---------------- 打包输出 ---------------- */

async function emitPack(id, lang, level, entries) {
  const jsonl = entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
  const raw = Buffer.from(jsonl, 'utf8')
  const gz = gzipSync(raw, { level: 9 })
  await writeFile(path.join(OUT_DIR, `${id}.jsonl.gz`), gz)
  return {
    id, lang, level, count: entries.length,
    file: `${id}.jsonl.gz`,
    bytes: gz.length,
    rawBytes: raw.length,
    sha256: sha256(gz),
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const packages = []
  const notes = []

  // ---- 英语主源：word-atlas 词光（CC BY 4.0，按 CEFR 等级切片） ----
  try {
    const json = await fetchGithubBlobJson('designfuchen/word-atlas', 'data/word-atlas.json', 'main')
    const arr = JSON.parse(json)
    if (!Array.isArray(arr)) throw new Error('word-atlas.json 非数组')

    const byLevel = Object.fromEntries(CEFR_LEVELS.map((l) => [l, []]))
    for (const e of arr) {
      const level = String(e.cefr || '').toUpperCase()
      if (byLevel[level]) byLevel[level].push(e)
    }

    const levels = ONLY_LEVEL ? [ONLY_LEVEL] : CEFR_LEVELS
    for (const level of levels) {
      const all = byLevel[level]
      const picked = LIMIT ? all.slice(0, LIMIT) : all
      if (!picked.length) continue
      for (const [i, batch] of chunk(picked, MAX_PER_PACK).entries()) {
        const part = picked.length > MAX_PER_PACK ? `-${i + 1}` : ''
        const test = LIMIT ? '-test' : ''
        const id = `en-${level.toLowerCase()}${part}${test}`
        packages.push(await emitPack(id, 'en', level, batch.map((e, k) => mapWordAtlas(e, i * MAX_PER_PACK + k))))
      }
      notes.push(`word-atlas ${level}：${all.length} 条 → ${picked.length} 条 → ${chunk(picked, MAX_PER_PACK).length} 包${LIMIT ? '（测试截断）' : ''}`)
    }
  } catch (err) {
    console.error('[offline-packs] 英语主源失败：', err.message)
    process.exitCode = 1
  }

  // ---- 旧 CEFR 数据源（仅显式 --test-source=cefr，授权不明，不用于正式包） ----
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

  // ---- carryword 测试源（仅显式指定时生成，不与主源混包） ----
  if (argv.get('test-source') === 'carryword') {
    const data = await fetchGithubJson('carryword/english-vocabulary', 'data/en-synonym-thesaurus.json', 'main')
    const picked = LIMIT ? data.entries.slice(0, LIMIT) : data.entries
    for (const [i, batch] of chunk(picked, MAX_PER_PACK).entries()) {
      const id = `en-carryword-test${picked.length > MAX_PER_PACK ? `-${i + 1}` : ''}`
      packages.push(await emitPack(id, 'en', 'B1', batch.map(mapEnglish)))
    }
    notes.push(`carryword 测试源：${data.entries.length} → ${picked.length} 条`)
  }

  // ---- 俄语：项目自写词条（降级测试包） ----
  try {
    const seeds = await loadLocalTs('src/data/wordDecks/russianDecks.ts', 'RU_A1_SEED')
    const picked = LIMIT ? seeds.slice(0, LIMIT) : seeds
    for (const [i, batch] of chunk(picked, MAX_PER_PACK).entries()) {
      const id = `ru-A1${picked.length > MAX_PER_PACK ? `-${i + 1}` : ''}${LIMIT ? '-test' : ''}`
      packages.push(await emitPack(id, 'ru', 'A1', batch.map(mapRussian)))
    }
    notes.push(`俄语降级源读取 ${seeds.length} 条，映射 ${picked.length} 条 → ${chunk(picked, MAX_PER_PACK).length} 包`)
  } catch (err) {
    console.error('[offline-packs] 俄语源失败：', err.message)
    process.exitCode = 1
  }

  const manifest = {
    manifestVersion: 1,
    generatedAt: new Date().toISOString(),
    maxWordsPerPack: MAX_PER_PACK,
    encoding: 'JSONL + gzip (one entry per line)',
    queryIndex: 'lemmaNormalized + lang',
    packages,
  }
  await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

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
        modifications: '从 data/word-atlas.json 提取 w/uk/us/senses/ex/syn/cefr/topic；按 CEFR（A1–C2）分组切片，每包 ≤200 词；中文释义取 senses[0].zh，英文释义存 senses[0].defEn；IPA 取英式 uk（去斜杠），美式存 tags；例句取 ex[0] 中英对照；同义词 syn 写入 tags/synonyms。未修改原释义文本，仅做字段映射与切片。',
        attribution: 'Word Atlas contributors (词光) — CC BY 4.0 — https://github.com/designfuchen/word-atlas',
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
        modifications: '阶段 1 俄语测试包使用项目自写词条（无第三方版权）；lemmaNormalized 去重音，ipaOrStress 保留重音写法。',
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
  console.log('[offline-packs] 生成 manifest.json + attribution.json 完成')
}

await main()
