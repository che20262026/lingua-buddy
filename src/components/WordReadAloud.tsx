import { useEffect, useRef, useState } from 'react'
import type { Settings } from '../types'
import type { PronunciationCompletion, PronunciationResult, WordEntry } from '../wordLabTypes'
import {
  READ_ALOUD_POLICY, feedbackText, pronunciationSupport,
  startReadAloudAttempt, startMediaReadAloudAttempt, toPronunciationResult, sentenceTokens,
  type PronunciationCoverage, type ReadAloudAttemptHandle, type MediaReadAloudAttemptHandle,
} from '../services/pronunciation'
import { speak, hasVoiceForLang, recordingSupported } from '../lib/speech'
import { Card, Chip, Icon, SectionTitle } from './ui'

/**
 * S2.5 跟读朗读（WordReadAloud）—— S2 验证页内部的后半段，不是独立页面。
 *
 * 流程：听标准音（自动 / 再听 / 慢速 / 只听单词）→ 跟读录音（≤10s，0.8s 最短，静音检测）
 *      → 克制反馈（只回答「读完整了吗」）→ 再读一次（≤2）/ 暂时跳过 / 去拼写。
 *
 * 严禁：百分制、星级、音素级准确率、「发音不标准」「你读错了」等判定性文案，
 *      以及把「我读完了」包装成识别成功（自评固定 mode='selfReported'）。
 */

export interface WordReadAloudProps {
  entry: WordEntry
  /** 默认朗读目标：S2 里含目标词的完整例句 */
  sentence: string
  settings: Settings
  /** 点击进入 S3；跳过时 skipped=true，XP 逻辑不变、不阻塞 */
  onContinue: (completion: PronunciationCompletion) => void
}

/** 目标词（含常见屈折）在例句 token 里是否命中 */
function isTargetToken(key: string, word: string): boolean {
  const w = word.toLowerCase()
  if (key === w) return true
  if (key === `${w}s` || key === `${w}es` || key === `${w}ed` || key === `${w}ing`) return true
  if (w.endsWith('e') && (key === `${w.slice(0, -1)}ing` || key === `${w.slice(0, -1)}ed`)) return true
  if (w.endsWith('y') && key === `${w.slice(0, -1)}ies`) return true
  return false
}

/** 是否含西里尔字母：俄语例句必须整句保真渲染，不能走拉丁分词 */
function hasCyrillic(s: string): boolean {
  return /[\u0400-\u04FF]/.test(s)
}

/** 例句逐词渲染：目标词始终高亮；有了结果后命中词绿、漏词灰。S2 例句区也复用它 */
export function HighlightSentence({ sentence, target, coverage }: {
  sentence: string
  target: string
  coverage?: PronunciationCoverage | null
}) {
  /* [多语言·俄语 Bug 修复] sentenceTokens 的正则只保留 [A-Za-z'-]，会把西里尔字母
   * 全部剔除，导致俄语例句被渲染成空白 —— 这正是 S2.5 看不到原句的根因。
   * 俄语走整句保真渲染，完整保留重音符号；词级 coverage 高亮对俄语无意义（无拉丁 token），跳过。
   * 英语路径逐字不变，既有断言不受影响。 */
  if (hasCyrillic(sentence)) {
    return <span className="en-text">{sentence}</span>
  }
  const tokens = sentenceTokens(sentence)
  return (
    <span className="en-text">
      {tokens.map((t, i) => {
        const isTarget = isTargetToken(t.key, target)
        const hit = coverage?.matched[i]
        const cls = coverage
          ? (hit ? 'bg-mint-100 text-emerald-700' : 'text-slate-400')
          : 'text-inherit'
        return (
          <span key={`${t.raw}-${i}`}>
            <span className={`inline-block rounded px-0.5 ${cls} ${isTarget ? 'font-black text-brand-700 underline decoration-2 decoration-brand-400 underline-offset-2' : ''}`}>
              {t.raw}
            </span>{' '}
          </span>
        )
      })}
    </span>
  )
}

/** 12 格音量条：Mock 模式用静态占位波形，真实录音用 RMS 电平 */
function WaveformBars({ level, mock, active }: { level: number; mock: boolean; active: boolean }) {
  const heights = mock
    ? [8, 15, 23, 12, 28, 18, 32, 14, 24, 11, 19, 9]
    : Array.from({ length: 12 }, (_, i) => {
      const base = 6 + (i % 4) * 3
      return active ? Math.min(34, base + Math.round(level * 260)) : base
    })
  return (
    <div className="flex h-9 items-center justify-center gap-1" aria-hidden="true">
      {heights.map((h, i) => (
        <span key={i} className={`w-1.5 rounded-full transition-all ${active ? 'bg-brand-500' : 'bg-brand-200'}`}
          style={{ height: `${h}px` }} />
      ))}
    </div>
  )
}

export function WordReadAloud({ entry, sentence, settings, onContinue }: WordReadAloudProps) {
  /** [S2.5 统一录音] 默认走真录音（recordingSupported 时）；仅无 MediaRecorder 的环境（如 jsdom / 老浏览器）
      落到演示模式。真实浏览器打开 S2.5 点录音即请求麦克风、10 秒上限、手动停止，与 apiMode 无关。 */
  const [mockMode, setMockMode] = useState(() => !recordingSupported())
  const [expanded, setExpanded] = useState(settings.wordReadAloudExpanded)
  /** [单屏化] 听音设置默认折叠为 0 高度但 DOM 保留：录音麦克风才是本页主体 */
  const [showDetails, setShowDetails] = useState(false)
  const [phase, setPhase] = useState<'idle' | 'listening' | 'recognizing' | 'result'>('idle')
  const [attempts, setAttempts] = useState(0)
  const attemptsRef = useRef(0)
  const [coverage, setCoverage] = useState<PronunciationCoverage | null>(null)
  const [lastResult, setLastResult] = useState<PronunciationResult | null>(null)
  const [lastMissed, setLastMissed] = useState<string[]>([])
  const [selfReported, setSelfReported] = useState(false)
  const [notice, setNotice] = useState('')
  const [degraded, setDegraded] = useState(false)
  const [level, setLevel] = useState(0)
  const [secondsLeft, setSecondsLeft] = useState(0)
  const handleRef = useRef<ReadAloudAttemptHandle | MediaReadAloudAttemptHandle | null>(null)
  const aliveRef = useRef(true)
  const targetWord = entry.word.toLowerCase()
  /** [多语言] 俄语词条用 ru-RU 发音；设备没有俄语语音包时给 UI 提示，绝不静默用英语音色念俄语 */
  const speechLang = entry.language === 'ru' ? 'ru-RU' : undefined
  const ruVoiceMissing = speechLang === 'ru-RU' && !hasVoiceForLang('ru-RU')

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false; handleRef.current?.cancel() }
  }, [])

  /** 换词 / 展开时自动播放一次例句标准音（口音与语速跟随既有设置） */
  useEffect(() => {
    if (!expanded || !settings.wordAutoPlayAudio || !sentence) return
    if (ruVoiceMissing) return
    try { speak(sentence, settings, speechLang) } catch { /* 无语音能力时静默 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentence, targetWord, expanded])

  /** 切到真实识别时先做四级环境判定，不支持就立即降级，绝不假装识别 */
  useEffect(() => {
    if (mockMode) { setDegraded(false); setNotice(''); return }
    const verdict = pronunciationSupport()
    if (!verdict.available) {
      setDegraded(true)
      setNotice(verdict.hint)
    }
  }, [mockMode])

  /** [手动模式] 已录时长正计时（0:0X / 0:10；满 10 秒由采集层自动 stop，之前由用户点停止） */
  useEffect(() => {
    if (phase !== 'listening' && phase !== 'recognizing') {
      setSecondsLeft(0)
      return
    }
    const id = setInterval(() => setSecondsLeft((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [phase])
  const mmss = (s: number) => `0:${String(s).padStart(2, '0')}`

  const playSentence = (rate?: number) => {
    if (ruVoiceMissing) return
    try { speak(sentence, rate === undefined ? settings : { ...settings, rate }, speechLang) } catch { /* noop */ }
  }
  const playWord = () => {
    if (ruVoiceMissing) return
    try { speak(entry.word, settings, speechLang) } catch { /* noop */ }
  }

  const buildCompletion = (skipped: boolean, result: PronunciationResult | null, missed: string[]): PronunciationCompletion => ({
    word: targetWord,
    skipped,
    attempts: attemptsRef.current,
    ...(result ? { lastResult: result } : {}),
    missedWords: missed,
  })

  /** 降级 / 跳过 / 完成后进入 S3 的唯一出口 */
  const proceed = (completion: PronunciationCompletion) => {
    handleRef.current?.cancel()
    onContinue(completion)
  }

  const startAttempt = () => {
    if (degraded || phase === 'listening' || phase === 'recognizing') return
    setNotice('')
    setSelfReported(false)
    setCoverage(null)
    setLastResult(null)
    setLevel(0)
    setPhase('recognizing')
    /* 真实模式走 MediaRecorder（与俄语同一底层），10 秒上限由服务层控制；
       Mock 仍走原演示路径，零麦克风零网络。 */
    const onLevel = (v: number) => { if (aliveRef.current) setLevel(v) }
    const onStatus = (s: 'listening' | 'recognizing') => { if (aliveRef.current) setPhase(s) }
    const handle: ReadAloudAttemptHandle | MediaReadAloudAttemptHandle = mockMode
      ? startReadAloudAttempt({ mode: 'mock', sentence, accent: settings.accent, onLevel, onStatus, manualStop: true })
      : startMediaReadAloudAttempt({ sentence, onLevel, onStatus, maxMs: 10000 })
    handleRef.current = handle
    void handle.result.then((outcome) => {
      if (!aliveRef.current) return
      handleRef.current = null
      setPhase('idle')
      if (outcome.kind === 'result') {
        const next = attemptsRef.current + 1
        attemptsRef.current = next
        setAttempts(next)
        setCoverage(outcome.coverage)
        setLastMissed(outcome.coverage.missedWords)
        setLastResult(toPronunciationResult(
          outcome.coverage,
          outcome.coverage.mock ? 'mock' : 'recognized',
        ))
        /** [S2.5 静音只提示] 声音较小时照常出分，仅附一句温和提示，不阻断、不自动停 */
        setNotice(outcome.notice || '')
        setSelfReported(false)
        setPhase('result')
        return
      }
      // tooShort / silent 不计入重试次数
      if (outcome.kind === 'tooShort' || outcome.kind === 'silent') {
        setNotice(outcome.message)
        return
      }
      if (outcome.kind === 'degrade') {
        setDegraded(true)
        setNotice(outcome.message)
      }
    })
  }

  const stopAttempt = () => {
    handleRef.current?.stop()
    setPhase('recognizing')
  }

  /** 自评跟读：明确标注「未做识别」，绝不生成覆盖率或伪装成识别成功 */
  const finishSelfReported = () => {
    const result: PronunciationResult = {
      coverage: 0,
      missedWords: [],
      mode: 'selfReported',
      at: new Date().toISOString(),
    }
    setSelfReported(true)
    proceed(buildCompletion(false, result, []))
  }

  const skip = () => {
    proceed(buildCompletion(true, lastResult, lastMissed))
  }

  const fb = coverage ? feedbackText(coverage) : null
  const canRetry = attempts < READ_ALOUD_POLICY.maxAttempts
  const readyToSpell = Boolean(coverage)

  if (!expanded) {
    return (
      <Card className="!p-4" >
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] font-bold text-ink">跟读这句（已收起）</p>
            <p className="mt-0.5 text-[10px] text-muted">随时可以展开；先听一遍标准音再决定。</p>
          </div>
          <button type="button" onClick={() => setExpanded(true)} className="btn-ghost !px-3 !py-2 !text-[11px]">
            <Icon name="mic" size={13} />展开跟读
          </button>
        </div>
      </Card>
    )
  }

  return (
    <Card testId="read-aloud" className="wl-ra-card !p-4">
      <SectionTitle
        title="跟读这句 · S2.5"
        subtitle="先听标准音，再把整句读出来。这里只看「读完整了吗」，不评判发音好坏。"
        right={mockMode ? <Chip tone="sun">演示模式</Chip> : <Chip tone="mint">真实识别</Chip>} />

      {/* [多语言] 俄语语音包缺失提示：不静默降级成英语音色念俄语 */}
      {ruVoiceMissing && (
        <p data-testid="ru-voice-missing" className="mt-2 rounded-xl bg-coral-100/70 px-3 py-2 text-[11px] font-bold leading-relaxed text-coral-600">
          当前设备未安装俄语语音包，无法朗读俄语标准音；你仍可继续跟读与拼写。
        </p>
      )}

      {/* [多语言·俄语 Bug 修复] 顶部原句区：带重音俄语例句 + 中文译文，用户必须看得见原句才跟读。
          英语路径的例句区逐字保留，既有断言不受影响。 */}
      {entry.language === 'ru' ? (
        <div data-testid="read-aloud-source" className="mt-2 rounded-2xl border border-brand-100 bg-brand-50/50 p-3.5">
          <p className="text-[10px] font-black tracking-widest text-brand-600">跟读原句 · 请看清再读</p>
          <p data-testid="read-aloud-source-ru" className="en-text mt-1.5 text-base font-bold leading-relaxed text-ink">
            <HighlightSentence sentence={entry.examples[0] ?? sentence} target={entry.word} coverage={coverage} />
          </p>
          <p data-testid="read-aloud-source-cn" className="mt-1 text-xs font-medium leading-relaxed text-muted">
            {entry.examples[1] ?? ''}
          </p>
        </div>
      ) : (
        /* 目标例句：目标词始终高亮；有结果后命中词绿、漏词灰 */
        <div className="wl-ra-source rounded-xl border border-brand-50 bg-white/70 px-3 py-2 text-[13px] italic leading-snug">
          <HighlightSentence sentence={sentence} target={entry.word} coverage={coverage} />
        </div>
      )}

      {/* [单屏化] 听音设置默认折叠：DOM 保留（结果文案与按钮不丢），
          视觉上让出空间给麦克风主体，用户需要时再展开。 */}
      <button type="button" onClick={() => setShowDetails((v) => !v)}
        aria-expanded={showDetails}
        className="mt-2 flex min-h-[36px] w-full items-center justify-center gap-1.5 rounded-xl bg-brand-50/60 text-[11px] font-bold text-brand-600">
        <Icon name="speaker" size={13} />{showDetails ? '收起听音设置' : '听音设置 · 再听 / 慢速 / 切换识别'}
      </button>
      <div className={`wl-ra-details ${showDetails ? 'open' : ''}`}>
        {/* Step 1：听标准音 */}
        <div className="mt-2 flex flex-wrap gap-1.5">
          <button type="button" onClick={() => playSentence()} className="btn-ghost !px-3 !py-2 !text-[11px]">
            <Icon name="speaker" size={13} />再听一遍
          </button>
          <button type="button" onClick={() => playSentence(0.65)} className="btn-ghost !px-3 !py-2 !text-[11px]">
            <Icon name="play" size={13} />慢速播放
          </button>
          <button type="button" onClick={playWord} className="btn-ghost !px-3 !py-2 !text-[11px]">
            <Icon name="headphones" size={13} />只听目标词
          </button>
        </div>
        <p className="mt-2 text-[10px] leading-relaxed text-muted">
          口音跟随设置里的「{settings.accent === 'en-GB' ? '英音' : settings.accent === 'en-AU' ? '澳音' : '美音'}」；
          读的是整句，孤立单词只作为辅助听力，不作为识别目标。
        </p>

        {/* 模式切换：演示模式角标始终明确，不与真实结果混淆 */}
        <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2">
          <p className="text-[10px] leading-relaxed text-muted">
            {mockMode
              ? '当前为演示模式：结果是模拟的，不代表真实识别，仅用于体验流程。'
              : '当前为真实识别：浏览器会请求麦克风权限，识别结果只用于词级完整性比对。'}
          </p>
          <button type="button" onClick={() => setMockMode((v) => !v)}
            className="shrink-0 rounded-lg bg-white px-2 py-1.5 text-[10px] font-bold text-brand-600 shadow-soft">
            {mockMode ? '切真实识别' : '切演示模式'}
          </button>
        </div>

        {/* 麦克风权限前置说明（移动端与桌面端同一段） */}
        <p className="mt-2 rounded-xl bg-brand-50/70 px-3 py-2 text-[10px] leading-relaxed text-brand-700">
          点击麦克风后浏览器会请求麦克风权限；读完由你点「停止」提交，中途停顿不会自动结束，
          音频只在本地用于「这句话读完整了吗」的词级比对，不会上传、不会保存。
        </p>
      </div>

      {/* Step 2：录音 / 降级自评 */}
      {!degraded ? (
        <div className={`mt-3 rounded-2xl border p-3.5 transition ${
          phase === 'listening' ? 'border-brand-300 bg-brand-50/60'
            : phase === 'recognizing' ? 'border-sun-200 bg-sun-100/40'
              : phase === 'result' ? 'border-mint-200 bg-mint-100/30' : 'border-white/80 bg-white/60'}`}>
          <WaveformBars level={level} mock={mockMode} active={phase === 'listening' || phase === 'recognizing'} />
          <p className="mt-1 text-center text-[11px] font-bold text-ink">
            {phase === 'listening' ? `录音中 ${mmss(secondsLeft)} / ${mmss(Math.round(READ_ALOUD_POLICY.maxRecordingMs / 1000))}，读完点停止 · 已录 ${secondsLeft} 秒`
              : phase === 'recognizing' ? (mockMode ? '演示模式 · 点停止后出结果…' : '正在整理听到的文字…')
                : phase === 'result' ? '这一遍读完啦'
                  : (mockMode ? '静态波形占位（演示模式不调用麦克风）' : '准备好了就点麦克风')}
          </p>
          {/* 2 次之后不再提供任何录音入口，只留「去拼写」与「暂时跳过」 */}
          {canRetry && (
            <div className="mt-2.5 flex gap-2">
              {phase === 'listening' || phase === 'recognizing' ? (
                <button type="button" onClick={stopAttempt} data-testid="readaloud-stop"
                  className="pron-mic-live btn-ghost flex-1 !py-2 !text-xs !border-coral-400 !text-coral-600">
                  <Icon name="check" size={13} />录音中 · 读完点击停止
                </button>
              ) : (
                <button type="button" onClick={startAttempt}
                  className="btn-primary flex-1 !py-2 !text-xs">
                  <Icon name="mic" size={13} />{attempts === 0 ? '点击开始录音' : '再读一次'}
                </button>
              )}
            </div>
          )}
          {!canRetry && (
            <p className="mt-2 text-center text-[10px] leading-relaxed text-muted">
              已经读了两次，可以再听一遍标准音，或直接去拼写。
            </p>
          )}
        </div>
      ) : (
        <div className="mt-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
          <p className="text-[11px] font-bold text-ink">听标准音 + 自评跟读</p>
          <p className="mt-1.5 text-[10px] leading-relaxed text-muted">{notice}</p>
          <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
            这一路没有做语音识别，也不会生成任何覆盖率；点下面按钮只是记一次自评跟读。
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button type="button" onClick={finishSelfReported} className="btn-primary flex-1 !py-2 !text-xs">
              <Icon name="check" size={13} />我读完了
            </button>
            <button type="button" onClick={skip} className="btn-ghost flex-1 !py-2 !text-xs">暂时跳过</button>
          </div>
        </div>
      )}

      {notice && !degraded && (
        <p className="mt-2.5 rounded-xl bg-sun-100/60 px-3 py-2 text-[11px] leading-relaxed text-[#a56a08]">{notice}</p>
      )}

      {/* Step 3：克制反馈 —— 完整度 / 可选静态提示 / 鼓励语 */}
      {fb && coverage && (
        <div className="mt-3 rounded-2xl bg-gradient-to-br from-mint-100/70 to-white p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-black text-emerald-700">{fb.headline}</p>
            {coverage.mock && <Chip tone="sun">演示模式结果</Chip>}
            {!coverage.mock && <Chip tone="mint">词级比对</Chip>}
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-ink/80">{fb.missedLine}</p>
          {entry.pronunciationTip && (
            <p className="mt-2 rounded-xl bg-white/80 px-3 py-2 text-[10px] leading-relaxed text-brand-700">
              词库小提示：{entry.pronunciationTip}
            </p>
          )}
          <p className="mt-2 text-[11px] leading-relaxed text-emerald-800">{fb.encouragement}</p>
          <p className="mt-2 border-t border-white/80 pt-2 text-[10px] leading-relaxed text-muted">
            只比对有没有读到这些词，不看音素、不给分数、也不下「准不准」的结论。
          </p>
        </div>
      )}

      {selfReported && (
        <p className="mt-2 text-[10px] text-muted">已记为自评跟读，未做语音识别。</p>
      )}

      {/* Step 4：继续 / 跳过。完成后才出现「去拼写」。
          底部 sticky 固定，热区 48px，移动端不用滑到底才能点。 */}
      <div className="wl-ra-actions mt-3 flex flex-wrap gap-2 border-t border-brand-50 pt-3">
        {readyToSpell && (
          <button type="button" onClick={() => proceed(buildCompletion(false, lastResult, lastMissed))}
            className="btn-primary flex-1 !py-2 !text-xs">
            去拼写<Icon name="right" size={13} />
          </button>
        )}
        {(attempts >= READ_ALOUD_POLICY.maxAttempts || degraded) && (
          <button type="button" onClick={skip} className="btn-ghost flex-1 !py-2 !text-xs">暂时跳过</button>
        )}
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-muted">
        跳过不扣 XP，之后复习时会再遇到这个词；跟读最多 2 次，随时可以直接继续。
      </p>
    </Card>
  )
}

/** 供 WordSession 选「含目标词的完整例句」：优先命中，退化到第一条 */
export function pickReadAloudSentence(entry: WordEntry): string {
  const tokens = entry.examples.map((ex) => sentenceTokens(ex))
  const idx = tokens.findIndex((ts) => ts.some((t) => isTargetToken(t.key, entry.word)))
  return entry.examples[idx >= 0 ? idx : 0] ?? ''
}
