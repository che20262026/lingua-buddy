/**
 * [阶段 3 · 离线词库包] 查询工具内的独立分组
 * ------------------------------------------------------------------
 * 与旧 en_core/ru_basic 内置包完全隔离：旧下载按钮/逻辑一行不改。
 * - 展示 manifest 里可下载的 CC BY 4.0 词包（按语言过滤）
 * - 下载进度、暂停/取消、删除；下载后包内检索（本地优先，未命中回退在线查词）
 * - 组件只调 service，不直接 fetch；朗读用既有 speak()
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  listPackCatalog, downloadOfflinePack, removeOfflinePack, listDownloaded,
  searchLexicon, abortPack,
  type PackManifestItem, type PackProgress, type OfflinePackMeta, type LexiconEntry,
} from '../../services/offlinePackService'
import { lookupOnline, type LookupResult } from '../../services/queryLookup'
import { searchBuiltinWords } from '../../services/wordSourceProvider'
import type { WordEntry } from '../../wordLabTypes'
import { speak, hasVoiceForLang } from '../../lib/speech'
import { Icon } from '../ui'
import type { Settings } from '../../types'

const STATUS_TEXT: Record<string, string> = {
  checking: '检查空间', downloading: '下载中', decompressing: '解压中',
  verifying: '校验中', writing: '写入本机', ready: '已完成', paused: '已暂停', error: '出错',
}

export function PackedLexicon({ lang, settings, notify }: {
  lang: 'en' | 'ru'
  settings: Settings
  notify: (message: string) => void
}) {
  const [catalog, setCatalog] = useState<PackManifestItem[]>([])
  const [downloaded, setDownloaded] = useState<OfflinePackMeta[]>([])
  const [progress, setProgress] = useState<Record<string, PackProgress>>({})
  const [activePack, setActivePack] = useState('')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<LexiconEntry[]>([])
  const [builtinHits, setBuiltinHits] = useState<WordEntry[]>([])
  const [online, setOnline] = useState<LookupResult | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const refresh = () => {
    void listPackCatalog().then(setCatalog)
    void listDownloaded().then((list) => {
      setDownloaded(list)
      setActivePack((prev) => prev || list.find((p) => p.lang === lang)?.id || '')
    })
  }
  useEffect(() => { refresh() }, [lang])

  const visible = useMemo(() => catalog.filter((p) => p.lang === lang), [catalog, lang])
  const readyIds = useMemo(() => new Set(downloaded.filter((p) => p.status === 'ready').map((p) => p.id)), [downloaded])

  const doDownload = async (p: PackManifestItem) => {
    const ctrl = new AbortController()
    abortRef.current = ctrl
    setProgress((prev) => ({ ...prev, [p.id]: { packId: p.id, status: 'checking', chunksDone: 0, chunksTotal: 0, bytesDownloaded: 0, bytesTotal: p.bytes } }))
    const result = await downloadOfflinePack(p.id, {
      signal: ctrl.signal,
      onProgress: (v) => setProgress((prev) => ({ ...prev, [p.id]: v })),
    })
    abortRef.current = null
    notify(result.ok ? `《${p.level} 词包》已下载，离线可查。` : `下载未完成：${result.message || result.code}`)
    refresh()
  }

  const doSearch = async (value: string) => {
    setQuery(value); setOnline(null)
    const local = await searchLexicon(value, lang, 20)
    setHits(local)
    // 本地优先第二层：内置种子词库纯同步检索，命中就绝不打云端
    const builtin = local.length ? [] : searchBuiltinWords(value, lang, 20)
    setBuiltinHits(builtin)
    if (!local.length && !builtin.length && value.trim()) {
      // 两层本地都未命中才回退在线查词；组件不 fetch，走 service
      const res = await lookupOnline(value.trim(), lang)
      setOnline(res)
    }
  }

  const readAloud = (word: string) => {
    const target = lang === 'ru' ? 'ru-RU' : 'en-US'
    if (target === 'ru-RU' && !hasVoiceForLang('ru-RU')) {
      notify('当前设备未安装俄语语音包，无法朗读。')
      return
    }
    speak(word, settings, target)
  }

  return (
    <section data-testid="packed-lexicon" className="mt-4 space-y-3 border-t border-brand-50 pt-4">
      <div>
        <h3 className="text-[13px] font-bold text-ink">离线词库包（CC BY 4.0）</h3>
        <p className="mt-0.5 text-[10px] text-muted">按等级下载；词源：Word Atlas contributors (词光)，CC BY 4.0</p>
      </div>

      {/* 包列表：独立分组，不碰旧 en_core/ru_basic */}
      <div className="space-y-2">
        {visible.length === 0 && (
          <p data-testid="packed-lexicon-empty" className="py-3 text-center text-[11px] text-muted">暂无可下载词包（可先运行构建脚本生成）</p>
        )}
        {visible.map((p) => {
          const ready = readyIds.has(p.id)
          const pg = progress[p.id]
          const busy = !!pg && !['ready', 'error', 'paused'].includes(pg.status)
          return (
            <div key={p.id} data-testid={`packed-pack-${p.id}`}
              className="flex items-center gap-3 rounded-2xl border border-brand-50 bg-white p-3">
              <span className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-brand-50 text-[11px] font-black text-brand-600">
                {p.level}
              </span>
              <button type="button" data-testid={`packed-pack-pick-${p.id}`}
                onClick={() => { setActivePack(p.id); setQuery(''); setHits([]); setOnline(null) }}
                className="min-w-0 flex-1 text-left">
                <p className="truncate text-[12px] font-bold text-ink">{p.level} · {p.count} 词</p>
                <p className="truncate text-[10px] text-muted">
                  {busy ? `${STATUS_TEXT[pg.status] || pg.status} ${pg.chunksDone}/${pg.chunksTotal}` : (ready ? '已下载，可离线检索' : `${Math.round(p.bytes / 1024)} KB`)}
                </p>
              </button>
              {ready ? (
                <button type="button" data-testid={`packed-pack-delete-${p.id}`}
                  onClick={() => { void removeOfflinePack(p.id).then(refresh); notify('词包已删除') }}
                  className="inline-flex min-h-[44px] items-center rounded-2xl border border-brand-100 px-3 text-[11px] font-bold text-brand-600">
                  删除
                </button>
              ) : busy ? (
                <button type="button" data-testid={`packed-pack-cancel-${p.id}`}
                  onClick={() => { abortPack(p.id); abortRef.current?.abort() }}
                  className="inline-flex min-h-[44px] items-center rounded-2xl border border-brand-100 px-3 text-[11px] font-bold text-brand-600">
                  取消
                </button>
              ) : (
                <button type="button" data-testid={`packed-pack-download-${p.id}`}
                  onClick={() => void doDownload(p)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-2xl border border-brand-100 px-3 text-[11px] font-bold text-brand-600">
                  <Icon name="download" size={14} />下载
                </button>
              )}
            </div>
          )
        })}
      </div>

      {/* 包内检索：本地优先，未命中回退在线 */}
      <div className="rounded-2xl border border-brand-50 bg-white p-3">
        <div className="flex items-center gap-2 rounded-xl bg-brand-50/50 px-3">
          <Icon name="search" size={16} className="text-brand-500" />
          <input data-testid="packed-search" value={query}
            onChange={(e) => void doSearch(e.target.value)}
            placeholder={lang === 'ru' ? '在已下载俄语词包中查词…' : '在已下载英语词包中查词…'}
            className="min-h-[44px] w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted/60" />
        </div>
        {hits.length > 0 && (
          <ul data-testid="packed-results" className="mt-2 divide-y divide-brand-50">
            {hits.map((hit) => (
              <li key={hit.id} data-testid="packed-hit" className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-bold text-ink">{hit.lemma}</span>
                    {hit.ipaOrStress && <span className="text-[10px] text-muted">/{hit.ipaOrStress}/</span>}
                  </div>
                  <p className="text-[12px] text-brand-600">{hit.senses[0]?.def}</p>
                  {hit.senses[0]?.defEn && <p className="text-[10px] italic text-muted">{hit.senses[0].defEn}</p>}
                </div>
                <button type="button" data-testid="packed-speak" aria-label={`朗读 ${hit.lemma}`}
                  onClick={() => readAloud(hit.lemma)}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                  <Icon name="speaker" size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {builtinHits.length > 0 && (
          <ul data-testid="packed-builtin-results" className="mt-2 divide-y divide-brand-50">
            {builtinHits.map((hit) => (
              <li key={`builtin-${hit.word}`} data-testid="packed-builtin-hit" className="flex items-start gap-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-bold text-ink">{hit.word}</span>
                    {hit.phonetic && <span className="text-[10px] text-muted">{hit.phonetic}</span>}
                  </div>
                  <p className="text-[12px] text-brand-600">{hit.meaningZh}</p>
                  <p className="text-[10px] text-muted">内置词库 · 无需联网</p>
                </div>
                <button type="button" data-testid="packed-speak" aria-label={`朗读 ${hit.word}`}
                  onClick={() => readAloud(hit.word)}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                  <Icon name="speaker" size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {online && hits.length === 0 && builtinHits.length === 0 && (
          <p data-testid="packed-online" className="mt-2 rounded-xl bg-sun-50 px-3 py-2 text-[11px] text-[#8a5b08]">
            {online.origin === 'online' ? `在线查词：${online.meaning}` : `本地与在线均未找到（${online.meaning}）`}
          </p>
        )}
      </div>
    </section>
  )
}
