import { useCallback, useEffect, useState } from 'react'
import { useVirtualWindow } from '../lib/useVirtualWindow'
import { useApp } from '../store/useAppStore'
import { Icon, SectionTitle } from '../components/ui'
import {
  downloadCetExamPack, listCetExamPacksAvailable, listDownloadedCetExamPacks,
  pauseCetExamDownload, removeCetExamPackDownload,
} from '../services/cetExamPackService'
import { listCetExamSets } from '../lib/cetExamDb'
import type {
  CetExamManifestItem, CetExamPackMeta, CetExamProgress, CetExamSet, CetExamType,
} from '../services/cetExamPackTypes'

/**
 * [CET 历年真题] 包管理页（不占底部导航，从设置页 / 学习页进入）
 * ---------------------------------------------------------------
 * 数据来源只有两个：cet-exams/manifest.json 与独立 IndexedDB 库。
 * 包内不含第三方解析；解析由我们自己的服务端 AI 生成。
 */
export function CetExamLibrary() {
  const { navigate, notify } = useApp()
  const [available, setAvailable] = useState<CetExamManifestItem[]>([])
  const [downloaded, setDownloaded] = useState<CetExamPackMeta[]>([])
  const [sets, setSets] = useState<CetExamSet[]>([])
  const [progress, setProgress] = useState<Record<string, CetExamProgress>>({})
  const [busy, setBusy] = useState('')
  const [examFilter, setExamFilter] = useState<CetExamType | 'ALL'>('ALL')

  const refresh = useCallback(async () => {
    const [catalog, installed, allSets] = await Promise.all([
      listCetExamPacksAvailable(), listDownloadedCetExamPacks(), listCetExamSets(),
    ])
    setAvailable(catalog)
    setDownloaded(installed)
    setSets(allSets)
  }, [])

  useEffect(() => { void refresh().catch(() => {}) }, [refresh])

  const doDownload = async (id: string) => {
    setBusy(id)
    const result = await downloadCetExamPack(id, {
      onProgress: (p) => setProgress((prev) => ({ ...prev, [id]: p })),
    })
    setBusy('')
    notify(result.ok ? `已下载 ${result.recordsWritten} 条真题` : (result.message || '下载失败'))
    await refresh().catch(() => {})
  }

  const doRemove = async (id: string) => {
    await removeCetExamPackDownload(id)
    notify('已删除这套真题包')
    await refresh().catch(() => {})
  }

  const visibleSets = sets.filter((s) => examFilter === 'ALL' || s.examType === examFilter)
  const installedIds = new Set(downloaded.map((p) => p.id))
  /* [性能] 333+ 套真题只渲染可视窗口，避免一次挂载数百 DOM 节点 */
  const vw = useVirtualWindow(visibleSets, { rowHeight: 64, overscan: 5 })

  return (
    <div className="mx-auto max-w-[680px] px-4 pb-32 pt-5" data-testid="cet-exam-library">
      <div className="rounded-3xl bg-white p-4 shadow-sm">
        <h1 className="font-display text-lg font-black text-ink">CET 历年真题</h1>
        <p className="mt-1 text-[11px] leading-relaxed text-muted">
          只保存客观题原文、选项和答案字母；解析由我们自己的服务端 AI 生成，不搬运任何第三方解析。
        </p>
        <div className="mt-3 flex gap-2">
          {(['ALL', 'CET4', 'CET6'] as const).map((t) => (
            <button key={t} type="button" onClick={() => setExamFilter(t)}
              className={`min-h-[40px] flex-1 rounded-xl px-3 text-xs font-bold transition ${examFilter === t ? 'bg-brand-500 text-white' : 'bg-slate-100 text-muted'}`}>
              {t === 'ALL' ? '全部' : t}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4">
        <SectionTitle title="真题包" subtitle="按年份下载到本地，离线也能练" />
        <div className="space-y-2">
          {available.length === 0 && (
            <div className="rounded-2xl bg-white p-4 text-[11px] leading-relaxed text-muted shadow-sm" data-testid="cet-exam-empty">
              暂时没有可用的真题包。等题库数据接入后，这里会列出 CET4 / CET6 各年份的离线包。
            </div>
          )}
          {available.filter((p) => examFilter === 'ALL' || p.examType === examFilter).map((p) => {
            const installed = installedIds.has(p.id) && downloaded.find((d) => d.id === p.id)?.status === 'ready'
            const pct = progress[p.id]
            return (
              <div key={p.id} className="rounded-2xl bg-white p-3 shadow-sm" data-testid={`cet-exam-pack-${p.id}`}>
                <div className="flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Icon name="book" size={18} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold text-ink">{p.title}</p>
                    <p className="text-[10px] text-muted">{p.questionCount} 题 · {(p.bytes / 1024).toFixed(0)} KB · {p.recordCount} 组</p>
                    {p.synthetic && <p className="text-[10px] text-coral-600">合成样例 · 仅供自测</p>}
                    {pct && pct.status !== 'ready' && (
                      <div className="mt-1">
                        <p className="text-[10px] text-brand-600" data-testid={`cet-exam-progress-${p.id}`}>
                          {pct.message || `${pct.status} · ${pct.recordsWritten} 组`}
                        </p>
                        {!!pct.audioTotal && (
                          <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
                            role="progressbar" aria-label="听力音频下载进度"
                            aria-valuemin={0} aria-valuemax={pct.audioTotal} aria-valuenow={pct.audioDone ?? 0}
                            data-testid={`cet-exam-audio-progress-${p.id}`}>
                            <div className="h-full rounded-full bg-brand-500 transition-all"
                              style={{ width: `${Math.round(((pct.audioDone ?? 0) / pct.audioTotal) * 100)}%` }} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  {installed ? (
                    <button type="button" onClick={() => void doRemove(p.id)}
                      className="min-h-[44px] rounded-xl bg-slate-100 px-3 text-[11px] font-bold text-muted" data-testid={`cet-exam-remove-${p.id}`}>
                      删除
                    </button>
                  ) : (
                    <button type="button" disabled={busy === p.id} onClick={() => void doDownload(p.id)}
                      className="min-h-[44px] rounded-xl bg-brand-500 px-3 text-[11px] font-bold text-white disabled:opacity-60"
                      data-testid={`cet-exam-download-${p.id}`}>
                      {busy === p.id ? '下载中' : '下载'}
                    </button>
                  )}
                </div>
                {busy === p.id && (
                  <button type="button" onClick={() => pauseCetExamDownload(p.id)} className="mt-2 text-[10px] text-muted underline">
                    暂停下载
                  </button>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="mt-5">
        <SectionTitle title="已下载的真题" subtitle="点一套开始演练" />
        {visibleSets.length === 0 ? (
          <p className="rounded-2xl bg-white p-4 text-[11px] text-muted shadow-sm">还没有下载真题。先选一个年份包吧。</p>
        ) : (
          <div ref={vw.boxRef} onScroll={vw.onScroll}
            className="max-h-[65vh] overflow-y-auto overscroll-contain" data-testid="cet-exam-set-list">
            <div style={{ height: vw.padTop }} />
            <div className="space-y-2">
              {vw.visible.map((s) => (
                <button key={s.id} type="button" onClick={() => navigate('cetExamSession', { cetSetId: s.id })}
                  className="flex min-h-[56px] w-full items-center gap-3 rounded-2xl bg-white p-3 text-left shadow-sm transition active:scale-[0.99]"
                  data-testid={`cet-exam-set-${s.id}`}>
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-mint-100 text-mint-600"><Icon name="play" size={16} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-bold text-ink">
                      {s.examType} {s.year} 年 {s.month} 月 第 {s.setNo} 套 · {s.part === 'reading' ? '阅读' : s.part === 'listening' ? '听力' : '翻译'}
                    </span>
                    <span className="block text-[10px] text-muted">{s.questions.length} 题 · 本地作答不联网</span>
                  </span>
                  <Icon name="right" size={15} />
                </button>
              ))}
            </div>
            <div style={{ height: vw.padBottom }} />
          </div>
        )}
      </div>
    </div>
  )
}
