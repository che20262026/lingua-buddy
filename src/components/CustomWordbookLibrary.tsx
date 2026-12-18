/**
 * [二级词库中心 · 栏 C] 自定义词库（阶段 3：创建 + AI 补全 + 管理 CRUD）
 * ------------------------------------------------------------------
 * - 四分支：list 词库卡片 / new 新建表单 / manage 词库管理 / editor 词条编辑。
 * - 新建：本地清洗 + 去重 + 上限拦截后落独立库（pending）→ 触发分批 AI 补全；
 *   进度 X/Y 实时显示；部分成功入库、失败留 pending 可重试；
 *   Mock / 降级明确标「演示补全」，绝不冒充真实 AI。
 * - 管理（阶段 3）：词库重命名 / 删除（二次确认 + 幂等清进度）；词条增删改；
 *   修改 lemma 同步 lemmaNormalized 并迁移进度 key（保留 SM-2 排程，避免孤儿）。
 * - 卸载 / 切走时 abort 在途补全，杜绝后台泄漏；不新增 localStorage 键 / 底栏。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../store/useAppStore'
import {
  CUSTOM_DB_NAME, MAX_WORDS_PER_IMPORT, detectLemmaLang, makeCustomId, normalizeLemma,
  listCustomBooks, listCustomWords, parseLemmaInput, putCustomBook, putCustomWords,
  patchCustomWords, patchCustomBook, deleteCustomBook, deleteCustomBookWords, deleteCustomWord,
  getCustomBook,
  type CustomLang, type CustomWord, type CustomWordbook,
} from '../lib/customWordDb'
import {
  countCustomProgress, deleteOneCustomProgress, pruneCustomProgress, rekeyCustomProgress,
} from '../lib/customWordRefs'
import {
  enrichWords, mergeEnrichment, type EnrichProgress,
} from '../services/customWordbookService'
import { startCustomBookSession } from '../lib/wordLabFlow'
import { isCurrentDeck, setCurrentDeck } from '../lib/currentDeck'
import { installOfflineWordSource } from '../services/wordSourceProvider'
import { Chip, Icon, Modal, ProgressBar, SectionTitle } from './ui'

type Pane = 'list' | 'new' | 'manage' | 'editor'

const LANG_LABEL: Record<CustomLang, string> = { en: '英语', ru: '俄语', auto: '自动识别' }
const LANG_CHOICES: CustomLang[] = ['auto', 'en', 'ru']

/** 删除二次确认目标 */
type ConfirmTarget =
  | { kind: 'book'; id: string; name: string }
  | { kind: 'word'; id: string; lemma: string; bookId: string }

/** 词条编辑草稿（字符串化输入，保存时再解析，避免受控输入被 AI 字段类型干扰） */
interface WordDraft {
  lemma: string
  pos: string
  ipaOrStress: string
  def: string
  examples: string
  level: string
  mediaId: string
}

interface BookView {
  book: CustomWordbook
  wordCount: number
  pendingCount: number
  demoCount: number
  readyCount: number
  learned: number
}

/** 单库补全进度（纯会话态，不写 localStorage） */
interface EnrichState extends EnrichProgress {
  running: boolean
  notice: string
}

export function CustomWordbookLibrary({ lang }: { lang: 'en' | 'ru' }) {
  const app = useApp()
  const [pane, setPane] = useState<Pane>('list')
  const [books, setBooks] = useState<CustomWordbook[]>([])
  const [wordStats, setWordStats] = useState<Record<string, {
    total: number
    pending: number
    demo: number
    ready: number
  }>>({})
  const [loading, setLoading] = useState(true)
  /** 每库补全进度；key=bookId */
  const [enrichStates, setEnrichStates] = useState<Record<string, EnrichState>>({})
  /** 在途请求取消句柄：卸载 / 切栏即 abort */
  const enrichControllers = useRef<Map<string, AbortController>>(new Map())
  const aliveRef = useRef(true)

  // 新建表单
  const [name, setName] = useState('')
  const [choice, setChoice] = useState<CustomLang>('auto')
  const [rawWords, setRawWords] = useState('')
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)

  // 管理：当前选中词库 / 词条列表 / 重命名草稿
  const [manageBookId, setManageBookId] = useState('')
  const [manageWords, setManageWords] = useState<CustomWord[]>([])
  const [renameValue, setRenameValue] = useState('')
  const [manageError, setManageError] = useState('')
  // 词条编辑：目标词条 id + 草稿；新增走同一草稿（targetId='' 表示新增）
  const [editTargetId, setEditTargetId] = useState('')
  const [draft, setDraft] = useState<WordDraft>({
    lemma: '', pos: '', ipaOrStress: '', def: '', examples: '', level: '', mediaId: '',
  })
  // 删除二次确认
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null)

  const refresh = useCallback(() => {
    setLoading(true)
    void listCustomBooks()
      .then(async (list) => {
        setBooks([...list].sort((a, b) => b.updatedAt - a.updatedAt))
        const stats: Record<string, { total: number; pending: number; demo: number; ready: number }> = {}
        await Promise.all(list.map(async (b) => {
          const words = await listCustomWords(b.id)
          stats[b.id] = {
            total: words.length,
            pending: words.filter((w) => !w.status || w.status === 'pending' || w.status === 'error').length,
            demo: words.filter((w) => w.status === 'demo').length,
            ready: words.filter((w) => w.status === 'ready').length,
          }
        }))
        setWordStats(stats)
      })
      .catch(() => { setBooks([]); setWordStats({}) })
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    aliveRef.current = true
    refresh()
    /** 卸载即取消全部在途补全，回调里再判 aliveRef，杜绝卸载后 setState */
    return () => {
      aliveRef.current = false
      for (const ctrl of enrichControllers.current.values()) ctrl.abort()
      enrichControllers.current.clear()
    }
  }, [refresh])

  const learnedBySource = useMemo(() => {
    const out: Record<string, number> = {}
    for (const p of Object.values(app.data.wordProgress.words)) {
      const src = (p as { source?: string }).source
      if (!src || !src.startsWith('custom:')) continue
      const id = src.slice('custom:'.length)
      out[id] = (out[id] || 0) + 1
    }
    return out
  }, [app.data.wordProgress.words])

  const views: BookView[] = books.map((book) => {
    const stat = wordStats[book.id] || { total: book.wordCount, pending: book.wordCount, demo: 0, ready: 0 }
    return {
      book,
      wordCount: stat.total,
      pendingCount: stat.pending,
      demoCount: stat.demo,
      readyCount: stat.ready,
      learned: learnedBySource[book.id] || 0,
    }
  })

  /** [阶段 4] 删除/改词/补全后重挂词源：firstShard 不留已删/旧词形，S4 lookupInDeck 不命中空卡片 */
  const reinstallSources = useCallback(() => {
    void installOfflineWordSource().catch(() => {})
  }, [])

  /**
   * 触发某词库的 AI 补全（分批串行在 service 内完成）。
   * - 可重入：同一库已有在途请求时先 abort 旧的；
   * - 部分成功：mergeEnrichment 只覆盖 ok 的词，失败保持 pending；
   * - 降级/Mock：mode≠live 时 status 标 demo，UI 显示「演示补全」；
   * - 卸载后不写库不 setState。
   */
  const runEnrich = useCallback(async (bookId: string, words: CustomWord[], onlyPending = false) => {
    const targets = onlyPending
      ? words.filter((w) => !w.status || w.status === 'pending' || w.status === 'error' || w.status === 'demo')
      : words
    if (!targets.length) return

    enrichControllers.current.get(bookId)?.abort()
    const ctrl = new AbortController()
    enrichControllers.current.set(bookId, ctrl)
    setEnrichStates((prev) => ({
      ...prev,
      [bookId]: { done: 0, total: targets.length, mode: 'live', running: true, notice: '' },
    }))

    const modeOfLang = (w: CustomWord): 'en' | 'ru' => w.lang === 'ru' ? 'ru' : 'en'
    const lang = modeOfLang(targets[0])
    try {
      const result = await enrichWords({
        words: targets.map((w) => ({
          lemma: w.lemma, lemmaNormalized: w.lemmaNormalized, lang: modeOfLang(w),
        })),
        lang,
        signal: ctrl.signal,
        onProgress: (p: EnrichProgress) => {
          if (!aliveRef.current) return
          setEnrichStates((prev) => ({
            ...prev,
            [bookId]: { ...p, running: true, notice: prev[bookId]?.notice || '' },
          }))
        },
      })
      if (!aliveRef.current || ctrl.signal.aborted) return

      /** mergeEnrichment 基于 targets 浅拷贝，id/bookId/source/createdAt 全部原样保留 */
      const merged = mergeEnrichment(targets, result.items, result.mode)
      await patchCustomWords(merged)
      /** 词数不变，仅刷新 updatedAt；失败不影响主流程 */
      void patchCustomBook(bookId, { updatedAt: Date.now() })
      setEnrichStates((prev) => ({
        ...prev,
        [bookId]: {
          done: result.items.length, total: targets.length,
          mode: result.mode, running: false, notice: result.notice,
        },
      }))
      reinstallSources() // 新补全的释义使词条变为可学，重挂进 firstShard
      refresh()
      app.notify(result.mode === 'live'
        ? `《${bookId}》补全完成：${result.liveCount} 词已写入真实释义`
        : `补全结束：${result.liveCount} 词成功、${result.failedCount} 词待重试${result.mode === 'demo' ? '（本次为演示补全，非真实 AI）' : ''}`)
    } catch {
      if (!aliveRef.current) return
      setEnrichStates((prev) => ({
        ...prev,
        [bookId]: {
          done: 0, total: targets.length, mode: 'degraded', running: false,
          notice: '补全服务异常，词条已保留为待补全，可稍后重试。',
        },
      }))
    } finally {
      enrichControllers.current.delete(bookId)
    }
  }, [app, refresh, reinstallSources])

  /* ---------------- 阶段 3：管理 / 词条 CRUD ---------------- */

  /** 载入某词库词条到管理面板（异常静默为空） */
  const loadManageWords = useCallback(async (bookId: string) => {
    if (!bookId) { setManageWords([]); return }
    const list = await listCustomWords(bookId)
    setManageWords([...list].sort((a, b) => a.lemma.localeCompare(b.lemma)))
  }, [])

  /** 选中词库进入管理面板 */
  const openManage = useCallback(async (bookId: string) => {
    setManageError('')
    setManageBookId(bookId)
    setConfirmTarget(null)
    const book = await getCustomBook(bookId)
    setRenameValue(book?.name ?? '')
    await loadManageWords(bookId)
    setPane('manage')
  }, [loadManageWords])

  /** 切到某词条编辑（targetId='' 表示新增） */
  const openEditor = useCallback((word?: CustomWord) => {
    setEditTargetId(word?.id ?? '')
    setDraft({
      lemma: word?.lemma ?? '',
      pos: word?.pos ?? '',
      ipaOrStress: word?.ipaOrStress ?? '',
      def: word?.senses?.[0]?.def ?? '',
      examples: (word?.senses?.[0]?.examples ?? []).join('\n'),
      level: word?.level ?? '',
      mediaId: word?.media?.id ?? '',
    })
    setManageError('')
    setPane('editor')
  }, [])

  /** 删除确认：book 级联清词条 + 幂等清进度；word 单条删 + 单条清进度 */
  const executeDelete = useCallback(async () => {
    const target = confirmTarget
    if (!target) return
    setConfirmTarget(null)
    if (target.kind === 'book') {
      await deleteCustomBookWords(target.id)   // 先清词条，再清库元数据，避免中途失败留孤儿
      await deleteCustomBook(target.id)
      app.update((prev) => ({
        ...prev,
        wordProgress: pruneCustomProgress(prev.wordProgress, target.id),
        // 删除的正是当前自定义库则清掉选择，词场首页安全回退到内置/包词源
        deckSelection: (prev.deckSelection.customBookId === target.id
          || prev.deckSelection.current?.source === 'custom' && prev.deckSelection.current.bookId === target.id)
          ? {
            ...prev.deckSelection,
            customBookId: undefined,
            current: prev.deckSelection.current?.source === 'custom'
              && prev.deckSelection.current.bookId === target.id ? undefined : prev.deckSelection.current,
          }
          : prev.deckSelection,
      }))
      setManageError('')
      if (manageBookId === target.id) { setManageBookId(''); setManageWords([]) }
      reinstallSources()
      refresh()
      app.notify(`《${target.name}》已删除，词条与相关学习进度已清理`)
    } else {
      const word = manageWords.find((w) => w.id === target.id)
      await deleteCustomWord(target.id)
      app.update((prev) => ({
        ...prev,
        wordProgress: deleteOneCustomProgress(prev.wordProgress, target.bookId, word?.lemmaNormalized ?? ''),
      }))
      await loadManageWords(target.bookId)
      reinstallSources()
      refresh()
      app.notify(`词条「${target.lemma}」已删除`)
    }
  }, [confirmTarget, manageBookId, manageWords, app, refresh, loadManageWords, reinstallSources])

  /** 重命名词库 */
  const saveRename = useCallback(async () => {
    const trimmed = renameValue.trim()
    if (!trimmed) { setManageError('词库名称不能为空'); return }
    if (trimmed.length > 40) { setManageError('词库名称不超过 40 个字'); return }
    if (!manageBookId) return
    const ok = await patchCustomBook(manageBookId, { name: trimmed })
    if (!ok) { setManageError('重命名失败，请重试'); return }
    setManageError('')
    refresh()
    app.notify('词库已重命名')
  }, [renameValue, manageBookId, app, refresh])

  /** 保存词条（新增或编辑）。lemma 变更时同步 lemmaNormalized 并迁移进度 key。 */
  const saveWord = useCallback(async (runAi: boolean) => {
    const lemma = draft.lemma.trim()
    if (!lemma || lemma.length > 64 || !/^[\p{L}\p{N}'’\- ]+$/u.test(lemma)) {
      setManageError('请输入合法单词（≤64 字，仅字母/数字/连字符/撇号/词内空格）')
      return
    }
    if (!manageBookId) { setManageError('请先选择词库'); return }
    const normalized = normalizeLemma(lemma)
    const lang: 'en' | 'ru' = detectLemmaLang(lemma)
    const senses = draft.def.trim()
      ? [{ def: draft.def.trim(), examples: draft.examples.split(/[\n\r]+/).map((s) => s.trim()).filter(Boolean) }]
      : []
    const now = Date.now()

    if (editTargetId) {
      const old = manageWords.find((w) => w.id === editTargetId)
      const next: CustomWord = {
        ...(old ?? {
          id: editTargetId, bookId: manageBookId, source: `custom:${manageBookId}`,
          createdAt: now, status: 'pending' as const, tags: [],
        }),
        lemma, lemmaNormalized: normalized, lang, pos: draft.pos.trim(),
        ipaOrStress: draft.ipaOrStress.trim(), senses, level: draft.level.trim(),
        media: draft.mediaId.trim() ? { id: draft.mediaId.trim(), hasIllustration: true } : undefined,
        updatedAt: now,
      }
      const ok = await putCustomWords([next])
      if (!ok) { setManageError('词条保存失败，请重试'); return }
      /** lemma 变了才迁移进度，且迁移在写库成功后执行，避免库写失败却动了进度 */
      if (old && old.lemmaNormalized !== normalized) {
        app.update((prev) => ({
          ...prev,
          wordProgress: rekeyCustomProgress(prev.wordProgress, manageBookId, old.lemmaNormalized, normalized),
        }))
      }
      app.notify('词条已保存')
    } else {
      const word: CustomWord = {
        id: makeCustomId('cw'), bookId: manageBookId, lemma, lemmaNormalized: normalized, lang,
        pos: draft.pos.trim(), ipaOrStress: draft.ipaOrStress.trim(), senses, level: draft.level.trim(),
        media: draft.mediaId.trim() ? { id: draft.mediaId.trim(), hasIllustration: true } : undefined,
        tags: [], status: 'pending', source: `custom:${manageBookId}`, createdAt: now, updatedAt: now,
      }
      const ok = await putCustomWords([word])
      if (!ok) { setManageError('词条新增失败，请重试'); return }
      await patchCustomBook(manageBookId, { wordCount: (await listCustomWords(manageBookId)).length })
      app.notify(runAi ? '词条已新增，正在补全释义…' : '词条已新增')
      if (runAi) void runEnrich(manageBookId, [word])
    }
    setPane('manage')
    await loadManageWords(manageBookId)
    reinstallSources() // lemma 变更/新增后重挂词源，firstShard 不留旧词形
    refresh()
  }, [draft, manageBookId, editTargetId, manageWords, app, refresh, loadManageWords, runEnrich, reinstallSources])

  /* ---------------- 阶段 4：开始学习 / 设为当前 / 词源刷新 ---------------- */

  /** 开始学习：从该自定义库起一场，走与内置/包完全相同的五步闭环 */
  const studyBook = useCallback((book: CustomWordbook) => {
    void startCustomBookSession(app, { id: book.id })
  }, [app])

  /** 设为当前：装词源 + 写统一引用（source=custom + 真实书名/语言/词数）+ 0XP 幂等标记（复用现有键） */
  const activateBook = useCallback(async (book: CustomWordbook) => {
    await installOfflineWordSource().catch(() => {})
    app.update((prev) => ({
      ...prev,
      deckSelection: setCurrentDeck(prev.deckSelection, {
        source: 'custom',
        bookId: book.id,
        lang: book.lang === 'ru' ? 'ru' : 'en',
        name: book.name,
        level: '',
        wordCount: book.wordCount,
      }),
    }))
    app.awardXp({
      id: `wordlab:custom:${book.id}:selected`,
      source: 'wordlab', action: 'deck_selected', amount: 0, meta: { internal: true },
    })
    app.notify(`已把《${book.name}》设为当前词库，回词场点「学新词」即可从它取词`)
  }, [app])

  /** 阶段 2 本地清洗：非法字符已在 parseLemmaInput 拦截；这里只做上限/去重/空值校验 */
  const submitNew = async () => {
    if (saving) return
    setFormError('')
    const title = name.trim()
    if (!title) { setFormError('请填写词库名称'); return }
    if (title.length > 40) { setFormError('词库名称不超过 40 个字'); return }

    const parsed = parseLemmaInput(rawWords)
    if (!parsed.length) { setFormError('请至少输入 1 个单词（支持换行、逗号、空格分隔）'); return }
    if (parsed.length > MAX_WORDS_PER_IMPORT) {
      setFormError(`单次最多 ${MAX_WORDS_PER_IMPORT} 词（识别到 ${parsed.length} 个），请分批导入`)
      return
    }

    const now = Date.now()
    const bookId = makeCustomId('cb')
    // auto：逐词按词形识别；显式选择则整库统一语言。去重键始终为 lemmaNormalized + lang。
    const langOf = (w: string): 'en' | 'ru' => choice === 'auto' ? detectLemmaLang(w) : choice
    const seen = new Set<string>()
    const words: CustomWord[] = []
    for (const lemma of parsed) {
      const lang = langOf(lemma)
      const normalized = lemma.normalize('NFC').toLowerCase().trim()
      const key = `${normalized}|${lang}`
      if (seen.has(key)) continue
      seen.add(key)
      words.push({
        id: `${bookId}_w${words.length}`,
        bookId,
        lemma,
        lemmaNormalized: normalized,
        lang,
        pos: '',
        ipaOrStress: '',
        senses: [],
        level: '',
        tags: [],
        status: 'pending',
        source: `custom:${bookId}`,
        createdAt: now,
        updatedAt: now,
      })
    }

    const book: CustomWordbook = {
      id: bookId,
      name: title,
      lang: choice,
      createdAt: now,
      updatedAt: now,
      wordCount: words.length,
      schemaVersion: 1,
    }
    setSaving(true)
    const okBook = await putCustomBook(book)
    const okWords = await putCustomWords(words)
    setSaving(false)
    if (!okBook || !okWords) {
      setFormError('本地词库写入失败，请检查浏览器存储设置后重试')
      return
    }
    setName('')
    setRawWords('')
    setChoice('auto')
    setPane('list')
    refresh()
    app.notify(`《${title}》已创建：录入 ${words.length} 词，正在分批补全释义…`)
    /** 落库成功后触发补全；补全失败不影响已创建的词库 */
    void runEnrich(bookId, words)
  }

  return (
    <section data-testid="custom-wordbook-library"
      className="rounded-3xl bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-black text-ink">自定义词库</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            只录入单词，释义与学习字段由 AI 分批补全；失败可重试，演示补全会明确标注。
            词库保存在本机独立存储 <span className="font-mono text-[10px]">{CUSTOM_DB_NAME}</span>。
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button type="button" data-testid="custombook-new"
            onClick={() => { setFormError(''); setPane(pane === 'new' ? 'list' : 'new') }}
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl px-2.5 text-[11px] font-bold transition ${
              pane === 'new' ? 'bg-brand-500 text-white' : 'bg-brand-50 text-brand-600'}`}>
            <Icon name="plus" size={14} />新建词库
          </button>
          <button type="button" data-testid="custombook-manage"
            onClick={() => {
              if (pane === 'manage' || pane === 'editor') { setPane('list'); return }
              const first = books[0]?.id
              if (first) void openManage(first)
              else setPane('manage')
            }}
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl px-2.5 text-[11px] font-bold transition ${
              pane === 'manage' || pane === 'editor' ? 'bg-brand-500 text-white' : 'bg-brand-50 text-brand-600'}`}>
            <Icon name="gear" size={14} />管理/设置
          </button>
        </div>
      </div>

      {/* 新建词库表单 */}
      {pane === 'new' && (
        <div data-testid="custombook-form" className="mt-3 space-y-3 rounded-2xl border border-brand-50 bg-[#fbfcff] p-3">
          <div>
            <label htmlFor="custombook-name" className="text-[11px] font-bold text-ink">词库名称</label>
            <input id="custombook-name" data-testid="custombook-name" value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：我的高频词"
              className="mt-1 min-h-[44px] w-full rounded-xl border border-brand-100 bg-white px-3 text-[12px] text-ink outline-none focus:border-brand-300" />
          </div>
          <div>
            <p className="text-[11px] font-bold text-ink">语言</p>
            <div className="mt-1 flex gap-2">
              {LANG_CHOICES.map((c) => (
                <button key={c} type="button" data-testid={`custombook-lang-${c}`}
                  aria-pressed={choice === c} onClick={() => setChoice(c)}
                  className={`min-h-[44px] flex-1 rounded-xl text-[11px] font-bold transition ${
                    choice === c ? 'bg-brand-500 text-white' : 'border border-brand-100 bg-white text-brand-600'}`}>
                  {LANG_LABEL[c]}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="custombook-words" className="text-[11px] font-bold text-ink">
              单词列表 <span className="font-normal text-muted">（换行 / 逗号 / 空格分隔，单次 ≤ {MAX_WORDS_PER_IMPORT} 词）</span>
            </label>
            <textarea id="custombook-words" data-testid="custombook-words" value={rawWords}
              onChange={(e) => setRawWords(e.target.value)}
              rows={5}
              placeholder={'resilience\nьеро, идти\nserendipity'}
              className="mt-1 w-full resize-y rounded-xl border border-brand-100 bg-white p-3 text-[12px] leading-relaxed text-ink outline-none focus:border-brand-300" />
          </div>
          {!!formError && (
            <p data-testid="custombook-form-error" role="alert"
              className="rounded-xl bg-sun-50 px-3 py-2 text-[11px] leading-relaxed text-[#8a5b08]">{formError}</p>
          )}
          <div className="flex gap-2">
            <button type="button" data-testid="custombook-submit" disabled={saving}
              onClick={() => void submitNew()}
              className="btn-primary min-h-[44px] flex-1 !py-2 !text-[11px] disabled:opacity-40">
              <Icon name="check" size={14} />{saving ? '正在保存…' : '创建词库'}
            </button>
            <button type="button" data-testid="custombook-cancel" onClick={() => setPane('list')}
              className="btn-ghost min-h-[44px] !py-2 !text-[11px]">取消</button>
          </div>
        </div>
      )}

      {/* 管理面板：词库重命名/删除 + 词条增删改（阶段 3） */}
      {pane === 'manage' && (
        <div data-testid="custombook-manage-panel" className="mt-3 space-y-3 rounded-2xl border border-brand-50 bg-[#fbfcff] p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-black text-ink">词库与词条管理</p>
            <button type="button" data-testid="custombook-manage-back"
              onClick={() => setPane('list')}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2.5 text-[11px] font-bold text-brand-600">
              <Icon name="left" size={13} />返回列表
            </button>
          </div>
          {books.length === 0 ? (
            <p className="py-5 text-center text-[11px] text-muted">还没有词库可管理，请先新建。</p>
          ) : (
            <>
              <label htmlFor="custombook-manage-select" className="text-[11px] font-bold text-ink">选择词库</label>
              <select id="custombook-manage-select" data-testid="custombook-manage-select"
                value={manageBookId}
                onChange={(e) => { void openManage(e.target.value) }}
                className="min-h-[44px] w-full rounded-xl border border-brand-100 bg-white px-3 text-[12px] text-ink outline-none focus:border-brand-300">
                {books.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}（{b.wordCount} 词）</option>
                ))}
              </select>
              {manageBookId && (
                <>
                  <div className="flex items-center gap-2">
                    <input data-testid="custombook-rename-input" value={renameValue}
                      onChange={(e) => setRenameValue(e.target.value)}
                      aria-label="词库名称"
                      className="min-h-[44px] min-w-0 flex-1 rounded-xl border border-brand-100 bg-white px-3 text-[12px] text-ink outline-none focus:border-brand-300" />
                    <button type="button" data-testid="custombook-rename-save"
                      onClick={() => void saveRename()}
                      className="btn-primary min-h-[44px] !py-2 !text-[11px]">重命名</button>
                    <button type="button" data-testid="custombook-delete-book"
                      onClick={() => setConfirmTarget({ kind: 'book', id: manageBookId, name: books.find((b) => b.id === manageBookId)?.name ?? '' })}
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-coral-100 bg-coral-50 text-coral-600"
                      aria-label="删除词库">
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-brand-50 pt-3">
                    <p className="text-[11px] font-bold text-ink">
                      词条（{manageWords.length}）<span className="font-normal text-muted"> · 已进复习 {countCustomProgress(app.data.wordProgress, manageBookId)}</span>
                    </p>
                    <button type="button" data-testid="custombook-word-add"
                      onClick={() => openEditor()}
                      className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-brand-500 px-2.5 text-[11px] font-bold text-white">
                      <Icon name="plus" size={13} />新增词条
                    </button>
                  </div>
                  {manageWords.length === 0 ? (
                    <p className="py-4 text-center text-[11px] text-muted">该词库暂无词条。</p>
                  ) : (
                    <ul data-testid="custombook-word-list" className="space-y-1.5">
                      {manageWords.map((w) => (
                        <li key={w.id} data-testid={`custombook-word-row-${w.id}`}
                          className="flex items-center gap-2 rounded-xl border border-brand-50 bg-white px-2.5 py-2">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[12px] font-bold text-ink">
                              {w.lemma}
                              {w.ipaOrStress && <span className="ml-1 font-normal text-muted">/ {w.ipaOrStress}/</span>}
                            </p>
                            <p className="truncate text-[10px] text-muted">
                              {w.senses?.[0]?.def || '（无释义）'} · {LANG_LABEL[w.lang]}
                              {w.status === 'ready' ? ' · 已补全' : w.status === 'demo' ? ' · 演示' : ' · 待补全'}
                            </p>
                          </div>
                          <button type="button" data-testid={`custombook-word-edit-${w.id}`}
                            onClick={() => openEditor(w)} aria-label={`编辑 ${w.lemma}`}
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-brand-100 text-brand-600">
                            <Icon name="edit" size={14} />
                          </button>
                          <button type="button" data-testid={`custombook-word-delete-${w.id}`}
                            onClick={() => setConfirmTarget({ kind: 'word', id: w.id, lemma: w.lemma, bookId: manageBookId })}
                            aria-label={`删除 ${w.lemma}`}
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-coral-100 bg-coral-50 text-coral-600">
                            <Icon name="trash" size={14} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
              {!!manageError && (
                <p data-testid="custombook-manage-error" role="alert"
                  className="rounded-xl bg-sun-50 px-3 py-2 text-[11px] text-[#8a5b08]">{manageError}</p>
              )}
            </>
          )}
        </div>
      )}

      {/* 词条编辑器：新增 / 编辑（阶段 3） */}
      {pane === 'editor' && (
        <div data-testid="custombook-editor" className="mt-3 space-y-3 rounded-2xl border border-brand-50 bg-[#fbfcff] p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] font-black text-ink">{editTargetId ? '编辑词条' : '新增词条'}</p>
            <button type="button" data-testid="custombook-editor-back"
              onClick={() => setPane('manage')}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2.5 text-[11px] font-bold text-brand-600">
              <Icon name="left" size={13} />返回管理
            </button>
          </div>
          {([
            { key: 'lemma', label: '单词', ph: 'resilience / идти' },
            { key: 'ipaOrStress', label: '音标 / 重音（俄语用重音符号 ˊ 或 U+0301）', ph: '英语 /rɪˈzɪliəns/；俄语无重音可留空' },
            { key: 'pos', label: '词性', ph: 'n. / v. / adj.' },
            { key: 'def', label: '中文释义', ph: '简洁中文释义' },
            { key: 'level', label: '等级', ph: 'A1 / B2 / C1（可留空）' },
            { key: 'mediaId', label: '配图标识（emoji / SVG id，留空用兜底）', ph: '如 🌱 或自定义 id' },
          ] as const).map((f) => (
            <div key={f.key}>
              <label htmlFor={`cw-${f.key}`} className="text-[11px] font-bold text-ink">{f.label}</label>
              <input id={`cw-${f.key}`} data-testid={`custombook-field-${f.key}`}
                value={draft[f.key]} onChange={(e) => setDraft((d) => ({ ...d, [f.key]: e.target.value }))}
                placeholder={f.ph}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-brand-100 bg-white px-3 text-[12px] text-ink outline-none focus:border-brand-300" />
            </div>
          ))}
          <div>
            <label htmlFor="cw-examples" className="text-[11px] font-bold text-ink">例句（每行一句）</label>
            <textarea id="cw-examples" data-testid="custombook-field-examples" value={draft.examples}
              onChange={(e) => setDraft((d) => ({ ...d, examples: e.target.value }))}
              rows={3} placeholder="She showed resilience.\nОн идёт домой."
              className="mt-1 w-full resize-y rounded-xl border border-brand-100 bg-white p-3 text-[12px] leading-relaxed text-ink outline-none focus:border-brand-300" />
          </div>
          {!!manageError && (
            <p data-testid="custombook-editor-error" role="alert"
              className="rounded-xl bg-sun-50 px-3 py-2 text-[11px] text-[#8a5b08]">{manageError}</p>
          )}
          <div className="flex gap-2">
            <button type="button" data-testid="custombook-word-save"
              onClick={() => void saveWord(false)}
              className="btn-primary min-h-[44px] flex-1 !py-2 !text-[11px]">保存词条</button>
            {!editTargetId && (
              <button type="button" data-testid="custombook-word-save-ai"
                onClick={() => void saveWord(true)}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-brand-100 bg-brand-50 px-2.5 text-[11px] font-bold text-brand-600">
                <Icon name="sparkles" size={13} />保存并 AI 补全
              </button>
            )}
          </div>
          <p className="text-[10px] leading-relaxed text-muted">
            修改单词会同步更新规范化词形并迁移已有学习进度；删除为受保护操作，需二次确认。
          </p>
        </div>
      )}

      {/* 词库卡片列表 */}
      {pane === 'list' && (
        <>
          {loading && (
            <p data-testid="custombook-loading" className="py-6 text-center text-[11px] text-muted">正在读取本机词库…</p>
          )}
          {!loading && views.length === 0 && (
            <p data-testid="custombook-empty" className="py-6 text-center text-[11px] leading-relaxed text-muted">
              还没有自定义词库。点右上角「新建词库」，录入单词即可创建。
            </p>
          )}
          {!loading && views.length > 0 && (
            <>
              <SectionTitle title="我的自定义词库" subtitle="按最近更新排序；词条与词库分开存储，删除按 bookId 精确级联。"
                right={<Chip tone="slate" className="!px-2 !py-0.5 !text-[10px]">{views.length} 库</Chip>} />
              <div className="mt-2 grid gap-2.5 sm:grid-cols-2">
                {views.map(({ book, wordCount, pendingCount, demoCount, readyCount, learned }) => {
                  const es = enrichStates[book.id]
                  const pct = es?.total ? Math.min(100, Math.round((es.done / es.total) * 100)) : 0
                  return (
                    <div key={book.id} data-testid={`custombook-card-${book.id}`}
                      className="rounded-2xl border border-brand-50 bg-[#fbfcff] p-3">
                      <div className="flex items-start gap-2">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                          <Icon name="dictionary" size={17} />
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[12px] font-black text-ink">{book.name}</p>
                          <p className="mt-0.5 text-[10px] text-muted">
                            {LANG_LABEL[book.lang]} · {wordCount} 词 · 已学 {learned} 词
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <Chip tone="brand" className="!px-2 !py-0.5 !text-[10px]">source: custom</Chip>
                            {isCurrentDeck(app.data.deckSelection, 'custom', book.id) && (
                              <Chip tone="mint" className="!px-2 !py-0.5 !text-[10px]">当前词库</Chip>
                            )}
                            <Chip tone="slate" className="!px-2 !py-0.5 !text-[10px]">v{book.schemaVersion}</Chip>
                            {readyCount > 0 && (
                              <Chip tone="mint" className="!px-2 !py-0.5 !text-[10px]">{readyCount} 词已补全</Chip>
                            )}
                            {demoCount > 0 && (
                              <Chip tone="sun" className="!px-2 !py-0.5 !text-[10px]">{demoCount} 词演示补全</Chip>
                            )}
                            {pendingCount > 0 && (
                              <Chip tone="coral" className="!px-2 !py-0.5 !text-[10px]">{pendingCount} 词待补全</Chip>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* 补全进度：批次串行、X/Y 实时显示 */}
                      {es && (es.running || es.notice) && (
                        <div data-testid={`custombook-enrich-${book.id}`} className="mt-2.5">
                          <div className="mb-1 flex justify-between text-[10px] font-bold text-brand-600">
                            <span>{es.running ? '正在分批补全释义…' : '补全已完成'}</span>
                            <span data-testid={`custombook-enrich-count-${book.id}`}>{es.done}/{es.total}</span>
                          </div>
                          <ProgressBar value={es.total ? es.done / es.total : 0} />
                          {!es.running && es.mode !== 'live' && !!es.notice && (
                            <p className="mt-1 text-[9px] leading-relaxed text-[#8a5b08]">{es.notice}</p>
                          )}
                        </div>
                      )}

                      <div className="mt-3 flex gap-2">
                        <button type="button" data-testid={`custombook-study-${book.id}`}
                          onClick={() => studyBook(book)}
                          className="btn-primary min-h-[44px] flex-1 !py-2 !text-[11px]">
                          <Icon name="play" size={13} />开始学习
                        </button>
                        <button type="button" data-testid={`custombook-select-${book.id}`}
                          onClick={() => { void activateBook(book) }}
                          className="btn-ghost min-h-[44px] !py-2 !text-[11px]">
                          {isCurrentDeck(app.data.deckSelection, 'custom', book.id) ? '已设为当前' : '设为当前'}
                        </button>
                        <button type="button" data-testid={`custombook-more-${book.id}`}
                          onClick={() => { void openManage(book.id) }}
                          aria-label={`管理 ${book.name}`}
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-brand-100 text-brand-600">
                          <Icon name="edit" size={14} />
                        </button>
                      </div>
                      {/* pending / demo / error 词条可重试；重试用 onlyPending=true，只补未 ready 的词 */}
                      {(pendingCount > 0 || demoCount > 0) && !es?.running && (
                        <button type="button" data-testid={`custombook-retry-${book.id}`}
                          onClick={() => {
                            void listCustomWords(book.id).then((ws) => void runEnrich(book.id, ws, true))
                          }}
                          className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl border border-sun-200 bg-sun-50 text-[11px] font-bold text-[#8a5b08] transition active:scale-[0.98]">
                          <Icon name="refresh" size={13} />重试补全{pendingCount > 0 ? `（${pendingCount} 词）` : '演示词条'}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}
      {/* lang 参数阶段 1 仅用于与词库中心语言上下文对齐；阶段 2 AI 补全按词形识别，不依赖此参数 */}
      <span className="hidden" data-custom-lang={lang} />

      {/* 删除二次确认：删除词库提示进度影响，删除单条词条为轻量确认 */}
      <Modal
        open={!!confirmTarget}
        danger
        title={confirmTarget?.kind === 'book' ? '删除词库？' : '删除词条？'}
        desc={confirmTarget?.kind === 'book'
          ? `《${confirmTarget.name}》及其全部词条将被删除；已进入复习队列的 ${countCustomProgress(app.data.wordProgress, confirmTarget.id)} 词进度会一并清理。此操作不可撤销。`
          : `词条「${confirmTarget?.kind === 'word' ? confirmTarget.lemma : ''}」将被删除，其学习进度也会清理。此操作不可撤销。`}
        confirmText="确认删除"
        onConfirm={() => { void executeDelete() }}
        onClose={() => setConfirmTarget(null)}
      />
    </section>
  )
}
