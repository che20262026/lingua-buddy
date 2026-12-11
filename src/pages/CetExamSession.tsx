import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useApp } from '../store/useAppStore'
import { Icon, SectionTitle } from '../components/ui'
import { AiErrorCard } from '../components/AiErrorCard'
import type { AiErrorCode } from '../components/aiErrorChannel'
import { MarkdownBlock } from '../components/MarkdownBlock'
import { CetActionBar } from '../components/CetActionBar'
import { useAudioPlayer } from '../lib/useAudioPlayer'
import { askQueryAi } from '../services/queryAi'
import {
  getCetExamSet, listCetExamProgressBySet, putCetExamProgress, getCetAudioBlob,
} from '../lib/cetExamDb'
import { ensureCetAudio } from '../services/cetExamPackService'
import type { CetExamQuestion, CetExamSet } from '../services/cetExamPackTypes'

/**
 * [CET 历年真题] 逐题演练页
 * ---------------------------------------------------------------
 * 判分只比较本地的答案字母；「AI 讲解」调用我们自己的服务端 chat，
 * 失败走 AiErrorCard，题库里的第三方解析从头到尾不参与。
 * [UI 重构] 单题聚焦：一次只渲染当前一题 + 可折叠原文，底部悬浮操作栏常驻；
 * [音频闭环] 按 audioId 从 cet_audio_blobs 取 Blob，缺失时静默补下（单段兜底）；
 * 全程不出现文件选择入口；作答 / 解析 / 存储写回逻辑与重构前逐字一致。
 */
const EXPLAIN_SYSTEM = [
  '你是四六级真题的中文讲解老师。',
  '只允许根据题目原文、选项和给出的答案字母推导解析。',
  '不要声称引用任何第三方解析或参考答案，不要编造出处。',
  '输出四段：## 正确答案 / ## 定位依据 / ## 其他选项 / ## 语言点。',
].join('\n')

const explainUser = (q: CetExamQuestion) => [
  `题干：${q.question}`,
  q.options.length ? `选项：${q.options.map((o) => `${o.key}. ${o.text}`).join('\n')}` : '本题为翻译题，无选项。',
  `答案字母：${q.answer || '未提供（请生成参考译文）'}`,
  '请用中文讲解，并控制在 500 字以内。',
].join('\n')

const errorCodeOf = (reason: string | undefined, status?: number): AiErrorCode => {
  if (status === 401 || status === 403 || status === 429 || status === 500
    || status === 502 || status === 503 || status === 504 || status === 408) return status
  if (reason === 'rate-limited') return 429
  if (reason === 'timeout') return 408
  return 'network'
}

export function CetExamSession() {
  const { params, navigate, notify } = useApp()
  const [set, setSet] = useState<CetExamSet | null>(null)
  const [choices, setChoices] = useState<Record<number, string>>({})
  const [explanations, setExplanations] = useState<Record<number, string>>({})
  const [explaining, setExplaining] = useState(0)
  const [aiError, setAiError] = useState<{ code: AiErrorCode; detail?: string } | null>(null)
  /* [UI 重构] 纯 UI 状态：当前题号、原文是否展开；不写任何存储 */
  const [currentIndex, setCurrentIndex] = useState(0)
  const [showMaterials, setShowMaterials] = useState(false)
  const [audioPhase, setAudioPhase] = useState<'none' | 'loading' | 'ready' | 'missing'>('none')
  const [audioMessage, setAudioMessage] = useState('')
  const audioReqRef = useRef(0)
  /** 同一 audioId 的并发下载只发一次；成功后清掉，重新下载真题包后可再次尝试 */
  const audioInFlightRef = useRef(new Map<string, Promise<boolean>>())
  const player = useAudioPlayer()

  const load = useCallback(async (id: string) => {
    const found = await getCetExamSet(id)
    setSet(found)
    if (!found) return
    const savedRows = await listCetExamProgressBySet(id)
    const next: Record<number, string> = {}
    const notes: Record<number, string> = {}
    for (const r of savedRows) {
      next[r.qNo] = r.choice
      if (r.explanation) notes[r.qNo] = r.explanation
    }
    setChoices(next)
    setExplanations(notes)
    setCurrentIndex(0)
    setShowMaterials(false)
  }, [])

  useEffect(() => {
    const id = params.cetSetId
    if (id) void load(id).catch(() => setSet(null))
    else setSet(null)
  }, [params.cetSetId, load])

  /* 离开本页 / 换套题时释放音频，避免 blob 与解码器残留 */
  useEffect(() => () => player.release(), [player.release])

  const answered = useMemo(() => Object.keys(choices).length, [choices])
  const correct = useMemo(() => {
    if (!set) return 0
    return set.questions.filter((q) => q.answer && choices[q.qNo] === q.answer).length
  }, [set, choices])

  const choose = (q: CetExamQuestion, key: string) => {
    if (!set) return
    setChoices((prev) => ({ ...prev, [q.qNo]: key }))
    void putCetExamProgress({
      id: `${set.id}:${q.qNo}`, setId: set.id, qNo: q.qNo, choice: key,
      correct: q.answer ? key === q.answer : false, answeredAt: Date.now(),
      explanation: explanations[q.qNo],
    }).catch(() => {})
  }

  const explain = async (q: CetExamQuestion) => {
    setAiError(null)
    setExplaining(q.qNo)
    const res = await askQueryAi({
      system: EXPLAIN_SYSTEM,
      user: explainUser(q),
      maxTokens: 600,
      fallbackText: 'AI 服务暂不可用，请稍后重试。',
    })
    setExplaining(0)
    if (!res.ok) {
      setAiError({ code: errorCodeOf(res.reason, res.status), detail: res.detail })
      return
    }
    setExplanations((prev) => ({ ...prev, [q.qNo]: res.content }))
    if (set) {
      void putCetExamProgress({
        id: `${set.id}:${q.qNo}`, setId: set.id, qNo: q.qNo,
        choice: choices[q.qNo] || '', correct: q.answer ? choices[q.qNo] === q.answer : false,
        answeredAt: Date.now(), explanation: res.content,
      }).catch(() => {})
    }
    notify('解析已生成（由我们自己的服务端 AI 完成）')
  }

  const goPrev = () => {
    player.pause()
    setAiError(null)
    setCurrentIndex((i) => Math.max(0, i - 1))
  }
  const goNext = () => {
    player.pause()
    setAiError(null)
    setCurrentIndex((i) => Math.min(Math.max((set?.questions.length ?? 1) - 1, 0), i + 1))
  }
  const submit = () => {
    player.release()
    notify(`本组已答 ${answered} / ${set?.questions.length ?? 0}，正确 ${correct}`)
    navigate('cetExamLibrary')
  }

  /**
   * 按 audioId 取本地音频：优先 IndexedDB 缓存，缺失时静默补下该段（无文件选择入口）。
   * 不再用「尝试过」永久守卫：重新下载真题包后可立即恢复。
   * 切题/换套一律先 release()（内部 revokeObjectURL），请求序号守卫避免异步回写旧题。
   */
  useEffect(() => {
    const req = ++audioReqRef.current
    player.release()
    if (!set || set.part !== 'listening') {
      setAudioPhase('none')
      setAudioMessage('')
      return
    }
    const index = Math.min(currentIndex, Math.max(set.questions.length - 1, 0))
    const audioId = set.questions[index]?.audioId || set.audioId || ''
    if (!audioId) {
      setAudioPhase('none')
      setAudioMessage('该套暂无配套音频')
      return
    }
    const missingHint = '音频缺失，请重新下载真题包'
    const run = async () => {
      const cached = await getCetAudioBlob(audioId)
      if (req !== audioReqRef.current) return
      if (cached?.blobData) {
        player.loadBlob(cached.blobData, cached.mimeType)
        setAudioPhase('ready')
        setAudioMessage('')
        return
      }
      let task = audioInFlightRef.current.get(audioId)
      if (!task) {
        setAudioPhase('loading')
        setAudioMessage('正在下载听力音频（1/1）')
        task = ensureCetAudio(audioId)
        audioInFlightRef.current.set(audioId, task)
        void task.finally(() => { audioInFlightRef.current.delete(audioId) })
      }
      const ok = await task
      if (req !== audioReqRef.current) return
      if (!ok) {
        setAudioPhase('missing')
        setAudioMessage(missingHint)
        return
      }
      const fresh = await getCetAudioBlob(audioId)
      if (req !== audioReqRef.current) return
      if (fresh?.blobData) {
        player.loadBlob(fresh.blobData, fresh.mimeType)
        setAudioPhase('ready')
        setAudioMessage('')
      } else {
        setAudioPhase('missing')
        setAudioMessage(missingHint)
      }
    }
    void run().catch(() => {
      if (req === audioReqRef.current) { setAudioPhase('missing'); setAudioMessage(missingHint) }
    })
    // 只随题集与题号触发；player 的回调均为稳定 useCallback
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set?.id, currentIndex])

  if (!set) {
    return (
      <div className="mx-auto max-w-[680px] px-4 pb-32 pt-5" data-testid="cet-exam-session-empty">
        <div className="rounded-3xl bg-white p-5 text-center shadow-sm">
          <p className="text-sm font-bold text-ink">还没有选中真题</p>
          <p className="mt-1 text-[11px] text-muted">先从真题库下载一套，再回来演练。</p>
          <button type="button" onClick={() => navigate('cetExamLibrary')} className="btn-primary mt-4 w-full">去真题库</button>
        </div>
      </div>
    )
  }

  const total = set.questions.length
  const q = set.questions[Math.min(currentIndex, Math.max(total - 1, 0))]
  const picked = q ? choices[q.qNo] : undefined
  const revealed = !!picked

  return (
    <div className="mx-auto max-w-[680px] space-y-3 px-4 pb-52 pt-5" data-testid="cet-exam-session">
      <div className="rounded-3xl bg-white p-4 shadow-sm">
        <p className="font-display text-base font-black text-ink">
          {set.examType} {set.year} 年 {set.month} 月 第 {set.setNo} 套
        </p>
        <p className="mt-1 text-[11px] text-muted">
          {set.part === 'reading' ? '阅读' : set.part === 'listening' ? '听力' : '翻译'} · 共 {total} 题 ·
          已答 {answered} · 正确 {correct}
        </p>
        <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-brand-500 transition-all"
            style={{ width: `${Math.round((answered / Math.max(total, 1)) * 100)}%` }} />
        </div>
        <button type="button" onClick={() => navigate('cetExamLibrary')}
          className="mt-3 min-h-[40px] text-[11px] font-bold text-brand-600">返回真题库</button>
      </div>

      {set.materials.length > 0 && (
        <div className="rounded-3xl bg-white p-4 shadow-sm" data-testid="cet-exam-materials">
          <SectionTitle title="题目原文" subtitle="阅读文章 / 听力文字稿 / 词库"
            right={
              <button type="button" onClick={() => setShowMaterials((v) => !v)}
                className="min-h-[44px] px-2 text-[11px] font-bold text-brand-600"
                data-testid="cet-exam-toggle-materials">
                {showMaterials ? '收起原文' : '查看原文'}
              </button>
            } />
          {showMaterials && set.materials.map((m) => (
            <div key={m.id} className="mt-2 rounded-xl bg-slate-50 p-3">
              <p className="text-[10px] font-bold text-muted">
                {m.kind === 'transcript' ? '听力文字稿' : m.kind === 'wordBank' ? '词库' : m.kind === 'paragraphs' ? '段落' : '文章'}
              </p>
              <pre className="mt-1 whitespace-pre-wrap break-words font-sans text-[12px] leading-relaxed text-ink">{m.text}</pre>
            </div>
          ))}
        </div>
      )}

      {q && (
        <div className="rounded-3xl bg-white p-4 shadow-sm" data-testid={`cet-exam-question-${q.qNo}`}>
          <div className="flex items-start gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-[11px] font-bold text-brand-600">{currentIndex + 1}</span>
            <p className="flex-1 text-[13px] font-semibold leading-relaxed text-ink">{q.question}</p>
          </div>
          {q.options.length > 0 ? (
            <div className="mt-3 space-y-1.5">
              {q.options.map((o) => {
                const isPicked = picked === o.key
                const isRight = revealed && q.answer === o.key
                return (
                  <button key={o.key} type="button" onClick={() => choose(q, o.key)}
                    className={`flex min-h-[44px] w-full items-start gap-2 rounded-xl px-3 py-2 text-left text-[12px] leading-relaxed transition ${isRight ? 'bg-mint-100 text-mint-600' : isPicked ? 'bg-coral-100 text-coral-600' : 'bg-slate-50 text-ink hover:bg-brand-50'}`}
                    data-testid={`cet-exam-option-${q.qNo}-${o.key}`}>
                    <span className="font-bold">{o.key}.</span><span className="flex-1">{o.text}</span>
                    {isRight && <Icon name="check" size={14} />}
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="mt-3 rounded-xl bg-sun-100/60 p-3 text-[11px] leading-relaxed text-[#8a5b08]">
              翻译题：题库只提供题干，参考译文由我们自己的服务端 AI 生成。
            </div>
          )}

          {revealed && q.answer && (
            <p className="mt-2 text-[11px] font-bold text-muted" data-testid={`cet-exam-result-${q.qNo}`}>
              {picked === q.answer ? '答对了' : `答错了 · 正确答案 ${q.answer}`}
            </p>
          )}

          {aiError && explaining === 0 && (
            <div className="mt-2">
              <AiErrorCard code={aiError.code} detail={aiError.detail}
                onRetry={() => void explain(q)} onDismiss={() => setAiError(null)}
                testId="cet-exam-ai-error" />
            </div>
          )}
          {explanations[q.qNo] ? (
            <div className="mt-3 rounded-xl border border-brand-100 bg-brand-50/50 p-3" data-testid={`cet-exam-explain-${q.qNo}`}>
              <MarkdownBlock content={explanations[q.qNo]} testId={`cet-exam-markdown-${q.qNo}`} />
            </div>
          ) : (
            <button type="button" disabled={explaining === q.qNo} onClick={() => void explain(q)}
              className="mt-3 min-h-[44px] w-full rounded-xl border border-brand-200 bg-white px-3 text-[11px] font-bold text-brand-600 disabled:opacity-60"
              data-testid={`cet-exam-explain-btn-${q.qNo}`}>
              {explaining === q.qNo ? 'AI 正在讲解…' : (q.options.length ? '让 AI 讲这道题' : 'AI 生成参考译文')}
            </button>
          )}
        </div>
      )}

      <div className="rounded-3xl bg-white p-4 text-center shadow-sm" data-testid="cet-exam-score">
        <p className="text-sm font-bold text-ink">本组已答 {answered} / {total}，正确 {correct}</p>
        <p className="mt-1 text-[10px] text-muted">作答只保存在这台设备；解析由我们自己的服务端生成。</p>
      </div>

      {/* [UI 重构] 悬浮栏放在页面末尾但 CSS fixed 常驻；不占底栏、不新增 localStorage 键 */}
      <CetActionBar
        part={set.part}
        currentIndex={currentIndex}
        total={total}
        onPrev={goPrev}
        onNext={goNext}
        onSubmit={submit}
        player={player}
        audioPhase={audioPhase}
        audioMessage={audioMessage}
      />
    </div>
  )
}
