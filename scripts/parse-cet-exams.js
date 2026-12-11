/**
 * CET 历年真题离线包解析器
 * ---------------------------------------------------------------
 * 合规红线（实现层面硬编码，不能靠口头约定）：
 *   只提取客观题的「题干原文 / 选项 / 答案字母」，以及题目阅读所需原文材料
 *   （passage / paragraphs / word_bank / transcript）。
 *   解析文本、答案依据、中文译文、写作范文、外部证据链接一律在读取阶段丢弃。
 *   AI 解析由我们自己的服务端生成，题库里任何解析都不进包。
 *
 * 输入二选一或同时：
 *   --db <path>          SQLite（cet-practice 的 data/cet6.db，Node 22 内置 node:sqlite）
 *   --input <dir>...     递归扫描 JSON（questions / papers / section_materials / corrections 签名）
 *   --fixture            合成样例，仅用于跑通链路与冒烟，产出标注 synthetic，不发布
 *
 * 输出：public/offline-packs/cet-exams/
 *   <examType>-<yearFrom>-<yearTo>[-n].jsonl.pkg  gzip(JSONL)，单包 ≤2MB
 *   manifest.json  独立清单（绝不写进主 offline-packs/manifest.json 的 packages）
 *   attribution.json / audit.json
 */
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
export const DEFAULT_OUT = path.join(ROOT, 'public', 'offline-packs', 'cet-exams')
export const MAX_PACK_BYTES = 2 * 1024 * 1024

/** 出现即整字段丢弃，绝不进包 */
export const FORBIDDEN_KEYS = [
  'analysis', 'analysis_text', 'analysis_json', 'answer_source', 'explanation',
  'note', 'notes', 'labels', 'evidence', 'evidence_urls', 'evidence_page',
  'evidence_location', 'answer_word', 'translation', 'translation_json',
  'reference_answer', 'model_answer', 'commentary', 'source_file', 'source_page',
  'manual_fixes', 'flags', 'flags_json', 'result_json',
]

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const cleanText = (v) => typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : ''

export function parseArgs(argv) {
  const out = { db: '', inputs: [], out: DEFAULT_OUT, limit: 0, dryRun: false, fixture: false, maxBytes: MAX_PACK_BYTES, audioRoot: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--db') out.db = argv[++i] || ''
    else if (a === '--input') { const v = argv[++i]; if (v) out.inputs.push(v) }
    else if (a === '--out') out.out = argv[++i] || DEFAULT_OUT
    else if (a === '--audio-root') out.audioRoot = argv[++i] || ''
    else if (a === '--limit') out.limit = Math.max(0, Number(argv[++i]) || 0)
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--fixture') out.fixture = true
    else if (a === '--max-bytes') out.maxBytes = Math.max(1024, Number(argv[++i]) || MAX_PACK_BYTES)
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`未知参数: ${a}`)
  }
  return out
}

/**
 * 听力音频唯一键：必须从 audio_path 原文推导，绝不能从被剥掉 cet4- 前缀的
 * paper_key 推导——真实题库里 CET4/CET6 存在同年月同套号的裸 key，曾导致
 * CET4 卷拿到 CET6 的 audioUrl（串音）。同一路径共用同一 id，天然去重。
 * 例：cet4/2020-09/第1套/听力/听力音频.m4a → cet4_2020_09_s1
 */
export function deriveAudioId(examType, audioPath) {
  const raw = cleanText(audioPath).replace(/\\/g, '/')
  const m = /^(?:(cet4|cet6)\/)?(\d{4})-(\d{2})\/第(\d+)套\//i.exec(raw)
  if (!m) return ''
  const type = (m[1] || cleanText(examType)).toLowerCase() === 'cet4' ? 'cet4' : 'cet6'
  const setNo = Number(m[4])
  if (!setNo) return ''
  return `${type}_${m[2]}_${m[3]}_s${setNo}`
}

/** section → part；writing 与未知题型直接返回 null（非客观题不收） */
export function mapSection(section) {
  const s = cleanText(section).toLowerCase()
  if (!s) return null
  if (s === 'listening') return 'listening'
  if (s === 'translation') return 'translation'
  if (s === 'reading' || s.startsWith('reading') || s === 'cloze' || s === 'matching') return 'reading'
  return null
}

/** paper_key: 2023-06-1 / cet4-2023-06-1 */
export function parsePaperKey(key) {
  const m = /^(?:cet4-)?(\d{4})-(\d{2})-(\d+)$/.exec(cleanText(key))
  if (!m) return null
  const month = Number(m[2])
  if (month < 1 || month > 12) return null
  return { year: Number(m[1]), month, setNo: Number(m[3]) }
}

export function examTypeOf(raw, uid = '') {
  const v = cleanText(raw).toLowerCase()
  if (v === 'cet4' || v === 'cet6') return v.toUpperCase()
  if (/^cet4-/i.test(uid)) return 'CET4'
  return 'CET6'
}

/** 只接受单个答案字母；选项命中时把单词答案转成字母，其余置空 */
export function normalizeAnswer(raw, options = []) {
  const s = cleanText(raw).toUpperCase()
  if (!s) return ''
  const letter = /^([A-Z])$/.exec(s)
  if (letter) {
    const key = letter[1]
    return options.some((o) => o.key === key) || options.length === 0 ? key : ''
  }
  const bracket = /^\(?([A-Z])\)?[\.、:]?$/.exec(s)
  if (bracket) return bracket[1]
  const hit = options.find((o) => cleanText(o.text).toUpperCase() === s)
  return hit ? hit.key : ''
}

function parseOptions(raw) {
  let list = raw
  if (typeof raw === 'string') {
    try { list = JSON.parse(raw) } catch { return [] }
  }
  if (!Array.isArray(list)) return []
  const out = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const key = cleanText(item.key ?? item.label ?? '').toUpperCase()
    const text = cleanText(item.text ?? item.content ?? '')
    if (!/^[A-Z]$/.test(key) || !text) continue
    if (!out.some((o) => o.key === key)) out.push({ key, text })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

/** 材料白名单：只取题目原文，不取翻译与解析 */
export function sanitizeMaterial(raw) {
  if (!raw || typeof raw !== 'object') return null
  let content = raw.content ?? raw.content_json ?? raw
  if (typeof content === 'string') {
    try { content = JSON.parse(content) } catch { return null }
  }
  if (!content || typeof content !== 'object') return null
  const pieces = []
  const add = (kind, value) => {
    const text = cleanText(value)
    if (text) pieces.push({ kind, text })
  }
  add('passage', content.passage)
  add('passage', content.passage2)
  if (Array.isArray(content.paragraphs)) {
    add('paragraphs', content.paragraphs
      .map((p) => `${cleanText(p?.label) ? `${cleanText(p.label)}. ` : ''}${cleanText(p?.text)}`)
      .filter(Boolean).join('\n'))
  }
  if (Array.isArray(content.word_bank)) {
    add('wordBank', content.word_bank.map((w) => `${cleanText(w?.key)}. ${cleanText(w?.text)}`).filter((s) => s.length > 3).join('\n'))
  }
  const transcript = content.transcript_all || content.transcript
  if (Array.isArray(transcript)) add('transcript', transcript.map(cleanText).filter(Boolean).join('\n\n'))
  else add('transcript', transcript)
  if (!pieces.length) return null
  const paperKey = cleanText(raw.paper_key ?? raw.paperKey)
  const section = cleanText(raw.section)
  const group = cleanText(raw.group_key ?? raw.groupKey)
  return {
    id: `${paperKey}:${section}:${group || 'primary'}`,
    paperKey,
    section,
    groupKey: group,
    pieces,
  }
}

/**
 * 题目清洗：输出字段严格白名单。
 * 额外返回 drop 统计，供 audit.json 核验（证明解析确实被剔除）。
 */
export function sanitizeQuestion(raw, ctx, stats) {
  if (!raw || typeof raw !== 'object') return null
  const part = mapSection(raw.section ?? raw.part)
  if (!part) { stats.droppedWriting += 1; return null }
  const paperKey = cleanText(raw.paper_key ?? ctx.paperKey)
  const meta = parsePaperKey(paperKey)
  if (!meta) { stats.droppedBadPaperKey += 1; return null }
  const examType = examTypeOf(raw.exam_type ?? ctx.examType, cleanText(raw.uid))
  const question = cleanText(raw.stem ?? raw.question ?? raw.prompt)
  if (!question) { stats.droppedNoStem += 1; return null }
  const options = part === 'translation' ? [] : parseOptions(raw.options_json ?? raw.options)
  if (part !== 'translation' && options.length < 2) { stats.droppedNoOptions += 1; return null }
  let answer = part === 'translation' ? '' : normalizeAnswer(raw.answer, options)
  const fixKey = cleanText(raw.uid)
  const fix = ctx.corrections?.[fixKey] ?? ctx.corrections?.[fixKey.replace(/^cet4-/, '')]
  if (fix) {
    const fixed = normalizeAnswer(fix.expected_answer, options)
    if (fixed) answer = fixed
  }
  const qNo = Number(raw.q_no ?? raw.qNo ?? 0) || 0
  const audioId = part === 'listening' ? cleanText(ctx.audioId) : ''
  const out = {
    qNo,
    question,
    options,
    answer,
    materialId: `${paperKey}:${cleanText(raw.section)}:${cleanText(raw.group_key) || 'primary'}`,
  }
  if (audioId && /^[a-z0-9]{4}_\d{4}_\d{2}_s\d+$/.test(audioId)) out.audioId = audioId
  if (part === 'translation') out.requiresAi = true
  if (!answer) stats.noAnswer += 1
  for (const key of FORBIDDEN_KEYS) if (key in raw) stats.removedFields[key] = (stats.removedFields[key] || 0) + 1
  stats.questions += 1
  return { examType, ...meta, part, question: out, uid: fixKey, audioId: out.audioId || '' }
}

/** 把 questions + materials 聚合成「一套卷一个 part」的 JSONL 记录 */
export function buildRecords(source, opts = {}) {
  const stats = {
    questions: 0, noAnswer: 0, droppedWriting: 0, droppedBadPaperKey: 0,
    droppedNoStem: 0, droppedNoOptions: 0, removedFields: {},
  }
  const paperMap = new Map((source.papers || []).map((p) => [cleanText(p.paper_key), p]))
  /** audio_path 原文 → audioId；用原始 paper_key（含 cet4-）查，避免跨类型串音 */
  const audioIdByPaperKey = new Map()
  for (const p of source.papers || []) {
    const pk = cleanText(p.paper_key)
    const path = cleanText(p.audio_path)
    if (!pk || !path) continue
    const id = deriveAudioId(examTypeOf(p.exam_type, pk), path)
    if (id) audioIdByPaperKey.set(pk, id)
  }
  const materialMap = new Map()
  for (const m of source.materials || []) {
    const parsed = sanitizeMaterial(m)
    if (parsed) materialMap.set(parsed.id, parsed)
  }
  const grouped = new Map()
  for (const q of source.questions || []) {
    const paperKey = cleanText(q.paper_key ?? paperMap.get(cleanText(q.paper_id))?.paper_key)
    const ctx = {
      paperKey,
      examType: paperMap.get(paperKey)?.exam_type ?? 'cet6',
      corrections: source.corrections || {},
      audioId: audioIdByPaperKey.get(paperKey) || '',
    }
    const item = sanitizeQuestion(q, ctx, stats)
    if (!item) continue
    const id = `${item.examType.toLowerCase()}-${item.year}-${String(item.month).padStart(2, '0')}-${item.setNo}-${item.part}`
    if (!grouped.has(id)) {
      grouped.set(id, {
        id, examType: item.examType, year: item.year, month: item.month,
        setNo: item.setNo, part: item.part, materials: [], questions: [], audioUrl: '',
        audioId: item.audioId || '',
      })
    }
    grouped.get(id).questions.push(item.question)
  }
  for (const rec of grouped.values()) {
    rec.questions.sort((a, b) => a.qNo - b.qNo)
    const ids = new Set(rec.questions.map((q) => q.materialId))
    const paperKey = `${rec.year}-${String(rec.month).padStart(2, '0')}-${rec.setNo}`
    const prefix = `${paperKey}:`
    for (const [mid, m] of materialMap) {
      if (!ids.has(mid) && !(rec.part === 'listening' && mid.startsWith(prefix) && mid.includes(':listening:'))) continue
      for (const [i, piece] of m.pieces.entries()) {
        rec.materials.push({ id: `${m.id}#${i}`, kind: piece.kind, text: piece.text })
      }
    }
    if (rec.part === 'listening') {
      rec.audioUrl = cleanText(paperMap.get(paperKey)?.audio_path)
    }
    rec.questions = rec.questions.map(({ materialId, ...rest }) => rest)
  }
  let records = [...grouped.values()].sort((a, b) =>
    a.examType.localeCompare(b.examType) || a.year - b.year || a.month - b.month || a.setNo - b.setNo || a.part.localeCompare(b.part))
  if (opts.limit) records = records.slice(0, opts.limit)
  return { records, stats }
}

/** 年份区间切片，gzip 后单包不超过 maxBytes */
export function planSlices(records, maxBytes = MAX_PACK_BYTES) {
  const byType = new Map()
  for (const r of records) {
    if (!byType.has(r.examType)) byType.set(r.examType, [])
    byType.get(r.examType).push(r)
  }
  const slices = []
  for (const [examType, list] of byType) {
    let bucket = [], raw = '', years = []
    const flush = () => {
      if (!bucket.length) return
      const body = raw.endsWith('\n') ? raw : `${raw}\n`
      const gz = gzipSync(Buffer.from(body, 'utf8'), { level: 9 })
      slices.push({ examType, years: [years[0], years[years.length - 1]], records: bucket, body, gz })
      bucket = []; raw = ''; years = []
    }
    for (const r of list) {
      const line = `${JSON.stringify(r)}\n`
      const trial = raw + line
      if (bucket.length && gzipSync(Buffer.from(trial, 'utf8'), { level: 9 }).length > maxBytes) {
        flush()
        raw = ''
      }
      bucket.push(r); raw = raw + line; years.push(r.year)
    }
    flush()
  }
  return slices
}

/**
 * 把 JSONL 引用的听力音频复制成扁平 ASCII 名的独立静态资源。
 * 音频已压缩，绝不 gzip、绝不塞进 .jsonl.pkg；每个包只列自己引用的 audioUnit。
 * 没有 --audio-root 时整段跳过，旧行为逐字节不变。
 */
export async function prepareAudioUnits({ slices, source, audioRoot, out }) {
  const empty = {
    unitsByPackage: [], stats: { audioUnits: 0, audioBytes: 0, audioMissing: 0 }, warnings: [],
  }
  if (!audioRoot) return empty
  const byId = new Map()
  for (const p of source.papers || []) {
    const key = cleanText(p.paper_key)
    const rel = cleanText(p.audio_path)
    if (!key || !rel) continue
    const id = deriveAudioId(examTypeOf(p.exam_type, key), rel)
    if (id && !byId.has(id)) byId.set(id, rel)
  }
  if (!byId.size) return empty

  const audioDir = path.join(out, 'audio')
  await mkdir(audioDir, { recursive: true })
  const rootResolved = path.resolve(audioRoot)
  const units = new Map()
  const warnings = []
  let audioBytes = 0
  let audioMissing = 0
  for (const [id, rel] of byId) {
    const src = path.resolve(rootResolved, rel)
    if (!src.startsWith(rootResolved + path.sep)) {
      audioMissing += 1
      warnings.push(`${id}: 音频路径越界`)
      continue
    }
    try {
      const buf = await readFile(src)
      const ext = /\.mp3$/i.test(rel) ? '.mp3' : '.m4a'
      const mimeType = ext === '.mp3' ? 'audio/mpeg' : 'audio/mp4'
      const file = `audio/${id}${ext}`
      const dest = path.join(out, file)
      const digest = sha256(buf)
      let upToDate = false
      try {
        const prev = await readFile(dest)
        upToDate = prev.length === buf.length && sha256(prev) === digest
      } catch { /* 首次生成 */ }
      if (!upToDate) await writeFile(dest, buf)
      units.set(id, { audioId: id, file, mimeType, bytes: buf.length, sha256: digest })
      audioBytes += buf.length
    } catch (err) {
      audioMissing += 1
      warnings.push(`${id}: ${err instanceof Error ? err.message : '读取失败'}`)
    }
  }
  const unitsByPackage = slices.map((slice) => {
    const ids = new Set()
    for (const r of slice.records) {
      if (r.audioId && units.has(r.audioId)) ids.add(r.audioId)
      for (const q of r.questions) if (q.audioId && units.has(q.audioId)) ids.add(q.audioId)
    }
    return [...ids].sort().map((id) => units.get(id))
  })
  return {
    unitsByPackage,
    stats: { audioUnits: units.size, audioBytes, audioMissing },
    warnings,
  }
}

async function collectFromDb(dbPath) {
  const mod = await import('node:sqlite')
  let db
  try { db = new mod.DatabaseSync(dbPath, { readOnly: true }) }
  catch { db = new mod.DatabaseSync(dbPath) }
  const all = (sql) => { try { return db.prepare(sql).all() } catch { return [] } }
  const out = {
    papers: all('SELECT * FROM papers'),
    questions: all('SELECT * FROM questions'),
    materials: all('SELECT * FROM section_materials'),
    corrections: {},
  }
  db.close()
  return out
}

async function walk(dir, files = []) {
  let entries
  try { entries = await readdir(dir, { withFileTypes: true }) } catch { return files }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) await walk(p, files)
    else if (e.isFile() && e.name.endsWith('.json')) files.push(p)
  }
  return files
}

async function applyCorrectionFile(out, file) {
  try {
    const json = JSON.parse(await readFile(file, 'utf8'))
    if (!json?.corrections || typeof json.corrections !== 'object') return
    if (json.description && /no objective answer changed/i.test(json.description)) return
    for (const [uid, fix] of Object.entries(json.corrections)) {
      out.corrections[uid] = { ...(out.corrections[uid] || {}), ...fix }
    }
  } catch { /* 校正文件坏了就忽略，绝不让解析中断 */ }
}

async function collectFromJson(dirs) {
  const out = { papers: [], questions: [], materials: [], corrections: {} }
  for (const dir of dirs) {
    for (const file of await walk(dir)) {
      if (/reflow_overrides\.json$/.test(file)) continue
      if (/reviewed_corrections/.test(file)) { await applyCorrectionFile(out, file); continue }
      let json
      try { json = JSON.parse(await readFile(file, 'utf8')) } catch { continue }
      const pick = (v) => Array.isArray(v) ? v : []
      out.papers.push(...pick(json.papers ?? (Array.isArray(json) ? json.filter((x) => x?.paper_key) : [])))
      out.questions.push(...pick(json.questions ?? (Array.isArray(json) ? json.filter((x) => x?.stem || x?.options_json) : [])))
      out.materials.push(...pick(json.section_materials ?? json.materials ?? (Array.isArray(json) ? json.filter((x) => x?.content_json) : [])))
      if (json.corrections && !json.description) await applyCorrectionFile(out, file)
    }
  }
  const dedupe = (list, key) => [...new Map(list.map((x) => [cleanText(x[key]) || JSON.stringify(x), x])).values()]
  out.papers = dedupe(out.papers, 'paper_key')
  out.questions = dedupe(out.questions, 'uid')
  out.materials = dedupe(out.materials, 'file_path')
  return out
}

/** 合成样例：验证清洗与打包链路，不发布 */
export function fixtureSource() {
  const paper = (key, examType) => ({ paper_key: key, exam_type: examType, audio_path: 'audio/' + key + '.mp3' })
  const q = (uid, paperKey, section, qNo, stem, options, answer) => ({
    uid, paper_key: paperKey, section, q_no: qNo, qtype: 'mcq', stem,
    options_json: options.map((text, i) => ({ key: 'ABCD'[i], text })), answer,
    analysis_text: '第三方解析一字不能进包', note: '第三方解析', evidence_urls: ['https://example.com'],
  })
  const passages = (key, section, text) => ({
    paper_key: key, section, group_key: 'primary',
    content_json: JSON.stringify({ passage: text }),
    translation_json: JSON.stringify({ passage: '第三方译文不能进包' }),
  })
  const papers = [paper('2023-06-1', 'cet4'), paper('2022-12-2', 'cet6')]
  const questions = [
    q('2023-06-1:reading1:46', '2023-06-1', 'reading1', 46, 'What does the passage mainly discuss?',
      ['Urban farming', 'Food safety', 'Climate policy', 'Public health'], 'A'),
    q('2023-06-1:reading1:47', '2023-06-1', 'reading1', 47, 'According to paragraph 2, the program aims to ___.',
      ['cut costs', 'train volunteers', 'reduce waste', 'sell products'], 'C'),
    q('2023-06-1:listening:23', '2023-06-1', 'listening', 23, 'Why was the woman late?',
      ['Traffic jam', 'Heavy rain', 'Missed bus', 'Woke up late'], 'B'),
    q('2023-06-1:translation:1', '2023-06-1', 'translation', 1, '把这段中文翻译成英文。', [], '参考答案不能进包'),
    q('2022-12-2:cloze:36', '2022-12-2', 'cloze', 36, 'Choose the best word for the blank.',
      ['however', 'therefore', 'moreover', 'meanwhile'], 'therefore'),
    q('2022-12-2:writing:1', '2022-12-2', 'writing', 1, 'Write an essay.', [], ''),
  ]
  const materials = [
    passages('2023-06-1', 'reading1', 'Urban farming has become a practical response to food supply challenges.'),
    { paper_key: '2023-06-1', section: 'listening', group_key: 'raw_transcript',
      content_json: JSON.stringify({ transcript_all: ['M: The train was delayed by heavy rain.', 'W: I see. Take your time.'] }) },
    { ...passages('2022-12-2', 'cloze', 'A word bank passage.'), content_json: JSON.stringify({ passage: 'A word bank passage.', word_bank: [{ key: 'A', text: 'however' }, { key: 'B', text: 'therefore' }, { key: 'C', text: 'moreover' }, { key: 'D', text: 'meanwhile' }] }) },
  ]
  return { papers, questions, materials, corrections: {} }
}

export async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('用法: node scripts/parse-cet-exams.js [--db <path>] [--input <dir>...] [--out <dir>] [--limit N] [--fixture] [--dry-run]')
    return
  }
  let source
  if (opts.fixture) source = fixtureSource()
  else if (opts.db || opts.inputs.length) {
    source = { papers: [], questions: [], materials: [], corrections: {} }
    if (opts.db) {
      const db = await collectFromDb(opts.db)
      source.papers.push(...db.papers); source.questions.push(...db.questions); source.materials.push(...db.materials)
      source.corrections = { ...source.corrections, ...db.corrections }
      console.log(`[cet] SQLite 读取：${db.papers.length} 套卷 / ${db.questions.length} 题 / ${db.materials.length} 份材料`)
    }
    for (const dir of opts.inputs) {
      const part = await collectFromJson([dir])
      source.papers.push(...part.papers); source.questions.push(...part.questions); source.materials.push(...part.materials)
      source.corrections = { ...source.corrections, ...part.corrections }
      console.log(`[cet] JSON 扫描 ${dir}：${part.questions.length} 题`)
    }
    if (!source.questions.length) throw new Error('没有找到题目数据：请把 cet6.db 放到 data/，或用 --input 指定含题目 JSON 的目录')
  } else {
    throw new Error('需要 --db / --input / --fixture 之一')
  }

  const { records, stats } = buildRecords(source, { limit: opts.limit })
  if (!records.length) throw new Error('清洗后没有任何可用题目')
  const slices = planSlices(records, opts.maxBytes)
  const audio = await prepareAudioUnits({ slices, source, audioRoot: opts.audioRoot, out: opts.out })
  const generatedAt = new Date().toISOString()
  const packages = []
  const writeMap = new Map()
  const used = new Map()
  for (const [sliceIndex, slice] of slices.entries()) {
    const base = `${slice.examType.toLowerCase()}-${slice.years[0]}-${slice.years[1]}`
    const n = used.get(base) || 0
    used.set(base, n + 1)
    const id = n ? `${base}-${n + 1}` : base
    const raw = Buffer.from(slice.body, 'utf8')
    writeMap.set(id, slice.gz)
    packages.push({
      id, kind: 'cet-exam', examType: slice.examType, years: slice.years,
      recordCount: slice.records.length,
      questionCount: slice.records.reduce((s, r) => s + r.questions.length, 0),
      file: `${id}.jsonl.pkg`, bytes: slice.gz.length, rawBytes: raw.length,
      sha256: sha256(slice.gz), rawSha256: sha256(raw),
      title: `${slice.examType} ${slice.years[0]}–${slice.years[1]} 历年真题`,
      audioUnits: audio.unitsByPackage[sliceIndex] ?? [],
      synthetic: opts.fixture || undefined,
    })
  }
  const manifest = {
    manifestVersion: 1, generatedAt, kind: 'cet-exam',
    encoding: 'JSONL + gzip (one entry per line)', maxPackBytes: opts.maxBytes,
    primaryManifest: '../manifest.json',
    stats: {
      records: records.length,
      questions: stats.questions,
      answered: stats.questions - stats.noAnswer,
      noAnswer: stats.noAnswer,
      droppedWriting: stats.droppedWriting,
      droppedNoStem: stats.droppedNoStem,
      droppedNoOptions: stats.droppedNoOptions,
      droppedBadPaperKey: stats.droppedBadPaperKey,
      removedFields: stats.removedFields,
      ...audio.stats,
    },
    packages,
  }
  if (audio.warnings.length) console.log(`[cet] 音频收集告警：${audio.warnings.slice(0, 5).join(' / ')}`)
  const attribution = {
    generatedAt,
    scope: '仅客观题题干原文、选项、答案字母，以及答题所需原文材料（passage/paragraphs/word_bank/transcript）',
    excluded: ['第三方参考答案', '第三方解析', '答案依据与证据链接', '写作范文', '中文译文'],
    aiAnalysis: '解析与参考译文由本应用服务端 AI 生成，题库内第三方解析未进包',
    source: opts.fixture ? 'synthetic fixture（仅供自测，不得发布）' : (opts.db ? `local SQLite: ${opts.db}` : 'local JSON export'),
    audio: opts.audioRoot
      ? '听力音频按 audioId 存为 audio/<audioId>.m4a 独立静态资源，未混入 JSONL；每包只列本包引用的单元'
      : '未指定 --audio-root，本次未分发听力音频',
  }

  if (opts.dryRun) {
    console.log(`[cet] dry-run：${records.length} 条记录 → ${packages.length} 个包，共 ${packages.reduce((s, p) => s + p.bytes, 0)} 字节`)
    console.log(packages.map((p) => `  ${p.file}  ${p.recordCount} 条 / ${p.questionCount} 题 / ${p.bytes}B`).join('\n'))
    return
  }
  await mkdir(opts.out, { recursive: true })
  for (const file of await readdir(opts.out)) {
    if (/^cet[46]-.*\.jsonl\.pkg$/.test(file)) await rm(path.join(opts.out, file))
  }
  for (const pkg of packages) {
    await writeFile(path.join(opts.out, pkg.file), writeMap.get(pkg.id))
  }
  await writeFile(path.join(opts.out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  await writeFile(path.join(opts.out, 'attribution.json'), JSON.stringify(attribution, null, 2) + '\n')
  console.log(`[cet] 生成 ${packages.length} 个包 / ${records.length} 条记录 / ${stats.questions} 题 → ${opts.out}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error('[cet] 解析失败:', err.message); process.exitCode = 1 })
}
