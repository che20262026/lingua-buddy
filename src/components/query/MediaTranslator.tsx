/**
 * [查询 Query · 板块一] 音视频 AI 翻译
 * ------------------------------------------------------------------
 * 音频（mp3/wav/m4a/webm）→ 直接送 ASR；
 * 视频（mp4/mov/webm）→ 前端 createMediaElementSource 抽音轨（≤15MB / ≤2min）
 * → 16kHz 单声道 WAV → 复用同一条 ASR → chat 深度解析。
 * 服务端 ASR 只认 WAV/Ogg，不上传原始视频；抽音轨失败给明确降级提示。
 * 全程防抖（in-flight 锁）+ 超时 + AiErrorCard 降级，绝不白屏。
 */
import { useRef, useState } from 'react'
import { useAbortableRequest } from '../../hooks/useAbortableRequest'
import { transcribeAudioBlob } from '../../services/transcribeAudio'
import {
  askQueryAi, mediaTranslationSystemPrompt, ensureSections,
  MEDIA_SECTIONS, MEDIA_FALLBACK_MARKDOWN, type QueryAiFailure,
} from '../../services/queryAi'
import {
  extractAudioFromVideo, isVideoFile, MAX_VIDEO_BYTES,
} from '../../lib/videoAudio'
import { codeFromStatus } from '../aiErrorChannel'
import { AiErrorCard } from '../AiErrorCard'
import { MarkdownBlock, MarkdownSkeleton } from '../MarkdownBlock'
import { Chip, Icon } from '../ui'
import type { Settings } from '../../types'

type Stage = 'idle' | 'extracting' | 'transcribing' | 'translating' | 'done'

const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|webm|opus)$/i
const MAX_AUDIO_BYTES = 8 * 1024 * 1024 // 与 transcribe 服务的 8MiB 上限对齐

export function MediaTranslator({ lang, settings }: { lang: 'en' | 'ru'; settings: Settings }) {
  const [stage, setStage] = useState<Stage>('idle')
  const [source, setSource] = useState('')
  const [translated, setTranslated] = useState('')
  const [notice, setNotice] = useState('')
  const [extractPct, setExtractPct] = useState(0)
  const [aiError, setAiError] = useState<QueryAiFailure | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const busyRef = useRef(false)
  const { nextSignal, isMounted } = useAbortableRequest()

  const pickFile = (file?: File | null) => {
    if (!file || busyRef.current) return
    setNotice(''); setSource(''); setTranslated(''); setAiError(null); setExtractPct(0)
    if (isVideoFile(file)) {
      if (file.size > MAX_VIDEO_BYTES) {
        setNotice('视频超过 15 MB，请压缩或截取 2 分钟内的片段后重试。')
        return
      }
      void runVideo(file)
      return
    }
    if (!AUDIO_EXT.test(file.name) && !file.type.startsWith('audio/')) {
      setNotice('请选择音频（mp3 / wav / m4a / ogg / webm）或视频（mp4 / mov / webm）。')
      return
    }
    if (file.size > MAX_AUDIO_BYTES) {
      setNotice('音频超过 8 MB，请截取前 2 分钟或压低码率后重试。')
      return
    }
    void run(file, file.name)
  }

  /** 视频 → 音轨：进度可见，失败时保留 ffmpeg 手动预处理这条出路 */
  const runVideo = async (file: File) => {
    busyRef.current = true
    const signal = nextSignal()
    setStage('extracting')
    setExtractPct(0)
    try {
      const extracted = await extractAudioFromVideo(file, {
        signal,
        onProgress: (pct) => { if (isMounted() && !signal.aborted) setExtractPct(pct) },
      })
      if (!isMounted() || signal.aborted) return
      if (!extracted.ok) {
        setNotice(extracted.reason === 'too-long'
          ? '视频超过 2 分钟，请截取片段后重试。'
          : `${extracted.detail || '音轨提取失败'}；也可用 ffmpeg 预先提取音轨（ffmpeg -i input.mp4 -vn -ar 16000 -ac 1 out.wav）后上传 out.wav。`)
        setStage('idle')
        return
      }
      await run(extracted.wav, file.name, signal)
    } finally {
      busyRef.current = false
    }
  }

  const run = async (blob: Blob, label: string, inherited?: AbortSignal) => {
    busyRef.current = true
    const signal = inherited || nextSignal()
    setStage('transcribing')
    try {
      const asr = await transcribeAudioBlob(blob, signal)
      if (!isMounted() || signal.aborted) return
      if (!asr.ok) {
        setNotice(asr.failure.reason === 'rate-limited'
          ? '转写服务有点忙（限流），请几十秒后重试。'
          : asr.failure.detail || '转写失败，请换一段更清晰的声音重试。')
        setStage('idle')
        return
      }
      setSource(asr.text)
      setStage('translating')
      const hint = lang === 'ru' ? '源语言为俄语。' : '源语言为英语。'
      const ai = await askQueryAi({
        system: mediaTranslationSystemPrompt(lang, hint),
        user: asr.text,
        signal,
        fallbackText: MEDIA_FALLBACK_MARKDOWN,
        task: 'analysis',
      })
      if (!isMounted() || signal.aborted) return
      const content = ai.ok ? ai.content : (ai.fallbackText || MEDIA_FALLBACK_MARKDOWN)
      setTranslated(ensureSections(content, MEDIA_SECTIONS))
      if (!ai.ok) {
        setAiError(ai)
        if (ai.reason === 'timeout') setNotice('当前网络较慢，请稍后重试；转写原文已保留。')
      }
      setStage('done')
    } finally {
      /* 只释放忙锁：stage 由各分支自己设置，不在 finally 里按旧闭包覆盖 */
      busyRef.current = false
    }
  }

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      setNotice(`${label}已生成，请长按或选中文本手动复制。`)
    }
  }

  const retry = () => {
    const input = fileRef.current?.files?.[0]
    if (input) { pickFile(input); return }
    setAiError(null)
  }

  const busy = stage === 'extracting' || stage === 'transcribing' || stage === 'translating'

  return (
    <section data-testid="query-media" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold text-ink">音视频 AI 翻译</h2>
          <p className="mt-0.5 text-[11px] text-muted">支持音视频，视频将自动提取音轨（限制大小）；{lang === 'ru' ? '俄语' : '英语'} → 中文</p>
        </div>
        <Chip tone={lang === 'ru' ? 'coral' : 'brand'} className="!text-[10px]">{lang === 'ru' ? '俄语' : '英语'}</Chip>
      </div>

      {/* 拖拽 + 点击上传：移动端点按即可，桌面可拖拽 */}
      <div
        data-testid="query-media-dropzone"
        onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer.files?.[0]) }}
        className={`rounded-2xl border-2 border-dashed p-5 text-center transition ${dragOver ? 'border-brand-500 bg-brand-50' : 'border-brand-100 bg-white'}`}
      >
        <Icon name="upload" size={26} className="mx-auto text-brand-500" />
        <p className="mt-2 text-xs font-semibold text-ink">拖拽音视频到这里，或点击选择</p>
        <p className="mt-0.5 text-[10px] text-muted">支持 mp3 / wav / m4a / mp4 / mov / webm · 视频 ≤ 15 MB · 时长 ≤ 2 分钟</p>
        <button type="button" data-testid="query-media-pick" onClick={() => fileRef.current?.click()}
          className="btn-primary mt-3 min-h-[44px] !px-5 !text-sm">
          <Icon name="upload" size={16} />选择音视频文件
        </button>
        <input ref={fileRef} type="file" accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.webm,.mp4,.mov" className="hidden"
          onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = '' }} />
      </div>

      {notice && <p data-testid="query-media-notice" role="status" className="rounded-xl bg-sun-100/60 px-3 py-2 text-[11px] leading-relaxed text-[#8a5b08]">{notice}</p>}

      {stage === 'extracting' && (
        <div data-testid="query-media-extracting" role="status" aria-live="polite"
          className="rounded-xl bg-brand-50 px-3 py-2.5">
          <div className="flex items-center justify-between text-[12px] font-semibold text-brand-600">
            <span className="flex items-center gap-2">
              <span className="h-3 w-3 animate-pulse rounded-full bg-brand-500" />
              正在提取音轨（需静音播放）…
            </span>
            <span>{extractPct}%</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-brand-100">
            <div className="h-full rounded-full bg-brand-500 transition-[width] duration-200" style={{ width: `${extractPct}%` }} />
          </div>
          <p className="mt-1.5 text-[10px] leading-relaxed text-brand-700">视频会在本机静音播放以读取声音，不会上传到第三方；约 2 分钟内完成。</p>
        </div>
      )}
      {stage === 'transcribing' && (
        <p data-testid="query-media-progress" className="text-xs font-semibold text-brand-600">正在转写声音…</p>
      )}
      {stage === 'translating' && <MarkdownSkeleton label="正在深度解析文化现象…" />}

      {aiError && (
        <AiErrorCard
          code={codeFromStatus(aiError.status || 0)}
          detail={aiError.detail}
          testId="query-media-ai-error"
          onRetry={retry}
          onDismiss={() => setAiError(null)}
        />
      )}

      {source && (
        <div data-testid="query-media-source" className="rounded-2xl border border-brand-50 bg-white p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-bold tracking-wide text-brand-600">转写原文</p>
            <button type="button" data-testid="query-copy-source" onClick={() => void copy(source, '转写原文')}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2 text-[11px] font-semibold text-brand-600">
              <Icon name="copy" size={14} />复制
            </button>
          </div>
          <p className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">{source}</p>
        </div>
      )}
      {translated && (
        <div data-testid="query-media-result" className="rounded-2xl border border-mint-100 bg-mint-100/30 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[10px] font-bold tracking-wide text-mint-600">深度解析</p>
            <button type="button" data-testid="query-copy-result" onClick={() => void copy(translated, '译文')}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2 text-[11px] font-semibold text-mint-600">
              <Icon name="copy" size={14} />复制
            </button>
          </div>
          <div className="mt-2"><MarkdownBlock content={translated} testId="query-media-markdown" /></div>
        </div>
      )}
      <p className="text-[10px] leading-relaxed text-muted">
        音频转写最长 120 秒；识别与翻译均由本机服务端代理，失败会自动降级，不会白屏。
      </p>
      {busy && <span className="sr-only" data-testid="query-media-busy">处理中</span>}
    </section>
  )
}
