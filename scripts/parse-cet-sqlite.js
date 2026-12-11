/**
 * 从真实 SQLite 题库（cet-practice 的 seed/cet6.db）提取四六级真题
 * ---------------------------------------------------------------
 * 合规红线（代码级硬约束，不靠口头约定）：
 *   1. 读取阶段用「列白名单」拼 SQL，绝不 SELECT * —— 解析字段根本不进内存。
 *   2. content_json 二次白名单：只取 passage / passage2 / paragraphs / word_bank /
 *      transcript（英文文字稿）/ prompt（翻译题干）；sentence_insights、
 *      sentence_insights_source、reference_translation、sentence_notes、
 *      analysis_text/json、中文译文 lines[].cn 全部在此丢弃。
 *   3. 答案只保留单个 A–Z 字母；脏答案（如整段参考译文）置空，绝不搬运。
 *   4. 只收 exam_type=cet4/cet6；kaoyan（考研）卷整卷排除。
 *   5. 写作题（非客观题）排除；翻译题 answer 留空 + requiresAi，走我们服务端 AI。
 *
 * 用法：
 *   node scripts/parse-cet-sqlite.js --db <path/to/cet6.db> [--out <dir>] \
 *        [--limit N] [--dry-run] [--max-bytes N] [--corrections <dir>]
 *   node scripts/parse-cet-sqlite.js --db <path> --inspect   # 只探表结构，不写文件
 *
 * 输出：public/offline-packs/cet-exams/
 *   cet4-<from>-<to>[-n].jsonl.pkg / cet6-*.jsonl.pkg   gzip(JSONL)，单包 ≤2MB
 *   manifest.json / attribution.json / audit.json
 *   注：后缀沿用项目规范的 .jsonl.pkg（gzip 内容），避免静态服务器二次解压；
 *       manifest.encoding 明确写 JSONL + gzip。
 */
import Database from 'better-sqlite3'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  buildRecords, planSlices, prepareAudioUnits, DEFAULT_OUT, MAX_PACK_BYTES,
  normalizeAnswer,
} from './parse-cet-exams.js'

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const cleanText = (v) => typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : ''

/** 读取列白名单：任何解析/译文/溯源列都不在这里，SQL 就不会把它们读出来 */
export const PAPER_COLUMNS = ['id', 'paper_key', 'year', 'month', 'set_no', 'exam_type', 'audio_path']
export const QUESTION_COLUMNS = [
  'id', 'uid', 'paper_id', 'paper_key', 'section', 'q_no', 'qtype', 'group_key',
  'stem', 'options_json', 'answer',
]
export const MATERIAL_COLUMNS = ['id', 'paper_id', 'section', 'group_key', 'directions', 'content_json']

/** 出现即整字段丢弃（审计计数用；值永不被读取） */
export const FORBIDDEN_COLUMNS = [
  'analysis_json', 'analysis_text', 'answer_source', 'source_file', 'source_page',
  'translation_json', 'sentence_insights', 'sentence_insights_source',
  'reference_translation', 'sentence_notes', 'flags_json', 'manual_fixes',
  'answer_checks', 'result_json', 'basis', 'summary', 'detail_json',
]

export function parseArgs(argv) {
  const out = {
    db: '', out: DEFAULT_OUT, limit: 0, dryRun: false, inspect: false,
    maxBytes: MAX_PACK_BYTES, correctionsDir: '', audioRoot: '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--db') out.db = argv[++i] || ''
    else if (a === '--out') out.out = argv[++i] || DEFAULT_OUT
    else if (a === '--limit') out.limit = Math.max(0, Number(argv[++i]) || 0)
    else if (a === '--max-bytes') out.maxBytes = Math.max(1024, Number(argv[++i]) || MAX_PACK_BYTES)
    else if (a === '--corrections') out.correctionsDir = argv[++i] || ''
    else if (a === '--audio-root') out.audioRoot = argv[++i] || ''
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--inspect') out.inspect = true
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error(`未知参数: ${a}`)
  }
  return out
}

/** 用户指定的第一步：列出所有表；顺带列字段与行数（只读，不取值） */
export function inspectSchema(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
  return tables.map((name) => {
    const quoted = name.replace(/"/g, '""')
    const columns = db.prepare(`PRAGMA table_info("${quoted}")`).all().map((r) => r.name)
    let rowCount = -1
    try { rowCount = db.prepare(`SELECT COUNT(*) AS n FROM "${quoted}"`).get().n } catch { /* 视图或锁表 */ }
    return { name, columns, rowCount }
  })
}

const quote = (s) => `"${String(s).replace(/"/g, '""')}"`

/** 只 SELECT 白名单列；缺列时自动剔除，避免不同版本 schema 差异导致整表读不出 */
export function readWhitelisted(db) {
  const pick = (table, wanted) => {
    const existing = new Set(db.prepare(`PRAGMA table_info(${quote(table)})`).all().map((r) => r.name))
    const cols = wanted.filter((c) => existing.has(c))
    if (!cols.length) throw new Error(`表 ${table} 缺少任何可用白名单列`)
    return db.prepare(`SELECT ${cols.map(quote).join(', ')} FROM ${quote(table)}`).all()
  }
  const papers = pick('papers', PAPER_COLUMNS)
  const questions = pick('questions', QUESTION_COLUMNS)
  const materials = pick('section_materials', MATERIAL_COLUMNS)
  const skipped = (table, wanted) => db.prepare(`PRAGMA table_info(${quote(table)})`).all()
    .map((r) => r.name).filter((c) => !wanted.includes(c))
  return {
    papers, questions, materials,
    skippedColumns: {
      papers: skipped('papers', PAPER_COLUMNS),
      questions: skipped('questions', QUESTION_COLUMNS),
      materials: skipped('section_materials', MATERIAL_COLUMNS),
    },
  }
}

const parseContent = (raw) => {
  if (raw && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return null
  try { return JSON.parse(raw) } catch { return null }
}

const parseOptions = (raw) => {
  if (Array.isArray(raw)) return raw
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : [] } catch { return [] }
}

/** 翻译题 prompt 形如「Directions: ... Answer Sheet 2.\n<中文段落>」；只留中文题干 */
const translationPrompt = (raw) => {
  const text = cleanText(raw)
  return text.replace(/^Directions:[\s\S]*?Answer Sheet\s*2\.?\s*/i, '').trim() || text
}

/** 听力文字稿：只取英文 en，丢 cn（第三方译文） */
function transcriptLines(groups) {
  const out = []
  for (const g of Array.isArray(groups) ? groups : []) {
    const lines = (Array.isArray(g?.lines) ? g.lines : [])
      .map((l) => {
        const en = cleanText(l?.en)
        if (!en) return ''
        const speaker = cleanText(l?.speaker)
        return speaker ? `${speaker}: ${en}` : en
      })
      .filter(Boolean)
    if (lines.length) out.push(lines.join('\n'))
  }
  return out
}

/**
 * 把真实行适配成 parse-cet-exams.js 的 buildRecords() 输入形状。
 * 关键点：
 *  - 材料没有 paper_key，用 paper_id → paper_key 映射
 *  - 题目的 group_key 与材料 group_key 常不一致（matching 尤其），以题目多数派为准重写材料
 *  - 听力 stem 全空：合成题干，文字稿作为 transcript 材料
 *  - matching options 全空：从段落 label/text 生成选项
 *  - 翻译题干藏在材料 content_json.prompt：提到题干与 passage 原文
 */
export function adaptSource(raw, opts = {}) {
  const paperKeyById = new Map(raw.papers.map((p) => [String(p.id), cleanText(p.paper_key)]))
  const keyOf = (q) => cleanText(q.paper_key) || paperKeyById.get(String(q.paper_id)) || ''
  const sectionOf = (q) => cleanText(q.section).toLowerCase()

  // 只保留 CET4 / CET6，考研卷整卷排除
  const allowedPapers = raw.papers.filter((p) => ['cet4', 'cet6'].includes(cleanText(p.exam_type).toLowerCase()))
  const allowedKeys = new Set(allowedPapers.map((p) => cleanText(p.paper_key)))
  const questions = raw.questions.filter((q) => allowedKeys.has(keyOf(q)))

  // 每个 (paper, section) 的题目 group_key 多数派，用于对齐材料 id
  const groupVote = new Map()
  for (const q of questions) {
    const k = `${keyOf(q)}:${sectionOf(q)}`
    const g = cleanText(q.group_key)
    if (!groupVote.has(k)) groupVote.set(k, new Map())
    const vote = groupVote.get(k)
    vote.set(g, (vote.get(g) || 0) + 1)
  }
  const groupOf = (paperKey, section) => {
    const vote = groupVote.get(`${paperKey}:${section}`)
    if (!vote) return ''
    let best = '', count = -1
    for (const [g, n] of vote) if (n > count) { best = g; count = n }
    return best
  }

  // 材料：二次白名单解析
  const paragraphsBySection = new Map()
  const promptBySection = new Map()
  const materials = []
  for (const m of raw.materials) {
    const paperKey = paperKeyById.get(String(m.paper_id)) || ''
    if (!allowedKeys.has(paperKey)) continue
    const section = cleanText(m.section).toLowerCase()
    const c = parseContent(m.content_json)
    if (!c) continue
    let content = {}
    if (section === 'listening') {
      content = { transcript_all: transcriptLines(c.groups) }
    } else if (section === 'matching') {
      content = {
        paragraphs: (Array.isArray(c.paragraphs) ? c.paragraphs : [])
          .map((p) => ({ label: cleanText(p?.label).toUpperCase(), text: cleanText(p?.text) }))
          .filter((p) => /^[A-Z]$/.test(p.label) && p.text),
      }
    } else if (section === 'cloze') {
      content = {
        passage: cleanText(c.passage),
        word_bank: (Array.isArray(c.word_bank) ? c.word_bank : [])
          .map((w) => ({ key: cleanText(w?.key).toUpperCase(), text: cleanText(w?.text) }))
          .filter((w) => /^[A-Z]$/.test(w.key) && w.text),
      }
    } else if (section.startsWith('reading')) {
      content = { passage: cleanText(c.passage), passage2: cleanText(c.passage2) }
    } else if (section === 'translation') {
      const p = c.prompt
      const prompt = translationPrompt(typeof p === 'string' ? p : cleanText(p?.text ?? p?.zh ?? p?.content))
      content = { passage: prompt }
      if (prompt) promptBySection.set(`${paperKey}:${section}`, prompt)
    } else {
      continue // writing 等材料不收
    }
    if (section === 'matching') paragraphsBySection.set(`${paperKey}:${section}`, content.paragraphs)
    materials.push({
      paper_key: paperKey,
      section,
      group_key: groupOf(paperKey, section),
      content_json: JSON.stringify(content),
    })
  }

  // 校正文件（可选）：只取 expected_answer 字母，不取 note/evidence
  const corrections = {}
  if (opts.correctionsDir) {
    // 由 main() 异步注入，这里保留接口
    Object.assign(corrections, opts.corrections || {})
  }

  // 题目适配
  const adapted = []
  for (const q of questions) {
    const paperKey = keyOf(q)
    const paper = allowedPapers.find((p) => cleanText(p.paper_key) === paperKey) || {}
    const section = sectionOf(q)
    let stem = cleanText(q.stem)
    let options = parseOptions(q.options_json)

    if (section === 'listening' && !stem) {
      stem = `Listen to the recording and choose the best answer to Question ${Number(q.q_no) || ''}.`
    }
    if (section === 'matching' && !options.length) {
      options = (paragraphsBySection.get(`${paperKey}:${section}`) || [])
        .map((p) => ({ key: p.label, text: p.text.length > 120 ? `${p.text.slice(0, 120)}…` : p.text }))
    }
    if (section === 'translation') {
      // 真实库 stem 是 Directions 说明；真正的中文题干在材料 prompt 里，必须替换
      const prompt = promptBySection.get(`${paperKey}:${section}`)
      if (prompt) stem = prompt
    }

    // 答案字母化：脏答案（整段译文/单词）在 options 里匹配不到 → 置空
    const answer = section === 'translation' ? '' : normalizeAnswer(q.answer, options)
    adapted.push({
      uid: cleanText(q.uid),
      paper_key: paperKey,
      exam_type: cleanText(paper.exam_type).toLowerCase(),
      section,
      q_no: Number(q.q_no) || 0,
      group_key: groupOf(paperKey, section) || cleanText(q.group_key),
      stem,
      options_json: JSON.stringify(options),
      answer,
    })
  }

  return {
    source: {
      papers: allowedPapers,
      questions: adapted,
      materials,
      corrections,
    },
    audit: {
      totalPapersInDb: raw.papers.length,
      keptPapers: allowedPapers.length,
      excludedKaoyanPapers: raw.papers.filter((p) => cleanText(p.exam_type).toLowerCase() === 'kaoyan').length,
      totalQuestionsInDb: raw.questions.length,
      keptQuestions: adapted.length,
      materialsInDb: raw.materials.length,
      keptMaterials: materials.length,
    },
  }
}

async function loadCorrections(dir) {
  const out = {}
  if (!dir) return out
  for (const file of await readdir(dir)) {
    if (!/^reviewed_corrections.*\.json$/.test(file)) continue
    try {
      const json = JSON.parse(await readFile(path.join(dir, file), 'utf8'))
      if (/no objective answer changed/i.test(json.description || '')) continue
      for (const [uid, fix] of Object.entries(json.corrections || {})) {
        const letter = normalizeAnswer(fix?.expected_answer)
        if (letter) out[uid] = { ...(out[uid] || {}), expected_answer: letter }
      }
    } catch { /* 校正文件损坏不影响主流程 */ }
  }
  return out
}

export async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) {
    console.log('用法: node scripts/parse-cet-sqlite.js --db <cet6.db> [--inspect] [--out <dir>] [--limit N] [--dry-run] [--max-bytes N] [--corrections <dir>] [--audio-root <resources目录>]')
    return
  }
  if (!opts.db) throw new Error('需要 --db <path/to/cet6.db>')

  const db = new Database(opts.db, { readonly: true, fileMustExist: true })
  try {
    const schema = inspectSchema(db)
    console.log(`[cet-sqlite] 表清单（${schema.length}）: ${schema.map((t) => t.name).join(', ')}`)
    const need = ['papers', 'questions', 'section_materials']
    for (const name of need) {
      if (!schema.some((t) => t.name === name)) throw new Error(`数据库缺少必需表: ${name}`)
    }
    if (opts.inspect) {
      for (const t of schema) {
        console.log(`\n[${t.name}] rows=${t.rowCount}\n  ${t.columns.join(', ')}`)
      }
      console.log('\n[cet-sqlite] --inspect 完成，未写任何文件')
      return
    }

    const raw = readWhitelisted(db)
    console.log(`[cet-sqlite] 白名单读取：${raw.papers.length} papers / ${raw.questions.length} questions / ${raw.materials.length} materials`)
    console.log(`[cet-sqlite] 未读取的解析列：${FORBIDDEN_COLUMNS.filter((c) => schema.some((t) => t.name === 'questions' && t.columns.includes(c))).join(', ') || '（无）'}`)

    const corrections = await loadCorrections(opts.correctionsDir)
    const { source, audit } = adaptSource(raw, { correctionsDir: opts.correctionsDir, corrections })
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
      const rawBuf = Buffer.from(slice.body, 'utf8')
      writeMap.set(id, slice.gz)
      packages.push({
        id, kind: 'cet-exam', examType: slice.examType, years: slice.years,
        recordCount: slice.records.length,
        questionCount: slice.records.reduce((s, r) => s + r.questions.length, 0),
        file: `${id}.jsonl.pkg`, bytes: slice.gz.length, rawBytes: rawBuf.length,
        sha256: sha256(slice.gz), rawSha256: sha256(rawBuf),
        title: `${slice.examType} ${slice.years[0]}–${slice.years[1]} 历年真题`,
        audioUnits: audio.unitsByPackage[sliceIndex] ?? [],
      })
    }
    const manifest = {
      manifestVersion: 1, generatedAt, kind: 'cet-exam',
      encoding: 'JSONL + gzip (one entry per line; file extension .jsonl.pkg avoids static-server double decompression)',
      requiresClientSideGunzip: true,
      maxPackBytes: opts.maxBytes,
      primaryManifest: '../manifest.json',
      sourceDb: path.basename(opts.db),
      stats: {
        ...audit,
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
    if (audio.warnings.length) console.log(`[cet-sqlite] 音频收集告警：${audio.warnings.slice(0, 5).join(' / ')}`)
    const attribution = {
      generatedAt,
      scope: '仅客观题题干原文、选项、答案字母，以及答题所需原文材料（passage/paragraphs/word_bank/英文听力文字稿）',
      excluded: [
        '第三方参考答案文本', '第三方解析与答案依据', 'sentence_insights',
        'reference_translation / sentence_notes', '听力文字稿中文译文', '写作范文',
        '来源溯源链接与 PDF 页码', 'kaoyan 考研卷整卷',
      ],
      aiAnalysis: '解析与参考译文由本应用服务端 AI 生成，题库内第三方解析一字未进包',
      source: `local SQLite: ${opts.db}`,
      audioNote: opts.audioRoot
        ? '听力音频按 audioId 存为 audio/<audioId>.m4a 独立静态资源，不混入 JSONL；按套按需下载后离线可听'
        : '未指定 --audio-root，听力音频未随包分发；题干与选项完整，文字稿随题呈现，可离线作答',
    }
    const auditReport = {
      generatedAt,
      ...audit,
      skippedColumns: raw.skippedColumns,
      cleaned: {
        records: records.length,
        questions: stats.questions,
        answered: stats.questions - stats.noAnswer,
        noAnswer: stats.noAnswer,
        droppedWriting: stats.droppedWriting,
        droppedNoStem: stats.droppedNoStem,
        droppedNoOptions: stats.droppedNoOptions,
        droppedBadPaperKey: stats.droppedBadPaperKey,
        removedFields: stats.removedFields,
        correctionsApplied: Object.keys(corrections).length,
      },
      sampleIds: records.slice(0, 5).map((r) => r.id),
    }

    if (opts.dryRun) {
      console.log(`[cet-sqlite] dry-run：${records.length} 条记录 → ${packages.length} 个包，共 ${packages.reduce((s, p) => s + p.bytes, 0)} 字节`)
      console.log(packages.slice(0, 10).map((p) => `  ${p.file}  ${p.recordCount} 条 / ${p.questionCount} 题 / ${p.bytes}B`).join('\n'))
      console.log(`[cet-sqlite] 审计：${JSON.stringify(auditReport.cleaned)}`)
      return
    }

    await mkdir(opts.out, { recursive: true })
    for (const file of await readdir(opts.out)) {
      if (/^cet[46]-.*\.jsonl\.pkg$/.test(file)) await rm(path.join(opts.out, file))
    }
    for (const pkg of packages) await writeFile(path.join(opts.out, pkg.file), writeMap.get(pkg.id))
    await writeFile(path.join(opts.out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
    await writeFile(path.join(opts.out, 'attribution.json'), JSON.stringify(attribution, null, 2) + '\n')
    await writeFile(path.join(opts.out, 'audit.json'), JSON.stringify(auditReport, null, 2) + '\n')
    console.log(`[cet-sqlite] 生成 ${packages.length} 个包 / ${records.length} 条记录 / ${stats.questions} 题 → ${opts.out}`)
    console.log(`[cet-sqlite] 审计：keptPapers=${audit.keptPapers} excludedKaoyan=${audit.excludedKaoyanPapers} noAnswer=${stats.noAnswer}`)
    if (opts.audioRoot) console.log(`[cet-sqlite] 音频：${audio.stats.audioUnits} 个单元 / ${(audio.stats.audioBytes / 1048576).toFixed(1)}MB / 缺失 ${audio.stats.audioMissing}`)
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error('[cet-sqlite] 解析失败:', err.message); process.exitCode = 1 })
}
