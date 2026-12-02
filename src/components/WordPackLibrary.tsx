/**
 * [二级词库中心] 词库包列表（整级大包，不再展示第 N 片）
 * ------------------------------------------------------------------
 * filter='cefr'   → 栏 B 在线扩展包：A1–C2 每级一个完整包
 * filter='legacy' → 栏 A 官方精选的可下载完整包：四级核心 / 雅思 5.5 / 俄语 A1…
 * 直接消费 public/offline-packs/manifest.json；三态按钮 下载 → 进度 → 开始学习。
 * 已下载包走 startPackSession 从包内取词；不新增 localStorage 键 / 底栏 / 直接 fetch。
 */
import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../store/useAppStore'
import { startPackSession } from '../lib/wordLabFlow'
import {
  listPackCatalog, downloadOfflinePack, listDownloaded, removeOfflinePack,
  type PackManifestItem, type PackProgress, type OfflinePackMeta,
} from '../services/offlinePackService'
import { Chip, Icon, ProgressBar } from './ui'

const BAND_ORDER = ['CEFR', 'CET', 'IELTS', 'ТРКИ']
const BAND_LABEL: Record<string, string> = {
  CEFR: 'CEFR 分级词库',
  CET: 'CET 考试词库',
  IELTS: '雅思 IELTS 词库',
  ТРКИ: '俄语 ТРКИ 词库',
}
const BAND_NOTE: Record<string, string> = {
  CEFR: '按欧洲语言共同参考框架 A1–C2 分级，覆盖听到 / 读到的高频词。',
  CET: '原「四级核心 / 六级核心」升级为可下载包，词义与例句完整保留。',
  IELTS: '原「雅思 5.5 / 6.5 / 7.5」升级为可下载包，按学术场景分级。',
  ТРКИ: '俄语 A1 / A2 词库，含重音、词性与六格变格数据。',
}

const packTitle = (p: PackManifestItem) => p.title || `${p.level} 词库`
const packSize = (p: PackManifestItem) => `${Math.max(1, Math.round(p.bytes / 1024))} KB`

export function WordPackLibrary({
  lang, filter = 'cefr', compact = false,
}: { lang: 'en' | 'ru'; filter?: 'cefr' | 'legacy'; compact?: boolean }) {
  const app = useApp()
  const [catalog, setCatalog] = useState<PackManifestItem[]>([])
  const [downloaded, setDownloaded] = useState<OfflinePackMeta[]>([])
  const [progress, setProgress] = useState<Record<string, PackProgress>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refreshDownloaded = () => {
    void listDownloaded().then(setDownloaded).catch(() => {})
  }

  const load = () => {
    setLoading(true)
    void listPackCatalog()
      .then((list) => { setCatalog(list); setError('') })
      .catch(() => { setCatalog([]); setError('词库清单读取失败，请检查网络后重试') })
      .finally(() => setLoading(false))
    refreshDownloaded()
  }

  useEffect(() => {
    let alive = true
    setLoading(true)
    void listPackCatalog()
      .then((list) => { if (alive) { setCatalog(list); setError('') } })
      .catch(() => { if (alive) { setCatalog([]); setError('词库清单读取失败，请检查网络后重试') } })
      .finally(() => { if (alive) setLoading(false) })
    refreshDownloaded()
    return () => { alive = false }
  }, [])

  const groups = useMemo(() => {
    const byBand = new Map<string, PackManifestItem[]>()
    for (const p of catalog) {
      if (p.lang !== lang) continue
      const kind = p.kind || 'cefr'
      if (kind !== filter) continue
      const band = p.band || (kind === 'legacy' ? 'CET' : 'CEFR')
      const list = byBand.get(band) || []
      list.push(p)
      byBand.set(band, list)
    }
    return [...byBand.entries()]
      .sort((a, b) => BAND_ORDER.indexOf(a[0]) - BAND_ORDER.indexOf(b[0]))
      .map(([band, list]) => ({
        band,
        list: [...list].sort((a, b) => a.level.localeCompare(b.level) || a.id.localeCompare(b.id)),
      }))
  }, [catalog, lang, filter])

  const readyIds = useMemo(
    () => new Set(downloaded.filter((p) => p.status === 'ready').map((p) => p.id)),
    [downloaded],
  )

  const doDownload = async (p: PackManifestItem) => {
    const ctrl = new AbortController()
    setProgress((prev) => ({
      ...prev,
      [p.id]: { packId: p.id, status: 'checking', chunksDone: 0, chunksTotal: 0, bytesDownloaded: 0, bytesTotal: p.bytes },
    }))
    const result = await downloadOfflinePack(p.id, {
      signal: ctrl.signal,
      onProgress: (v) => setProgress((prev) => ({ ...prev, [p.id]: v })),
    })
    // 无论成败都要结束进度态，否则按钮会永远停在「下载中 0%」
    setProgress((prev) => ({
      ...prev,
      [p.id]: {
        packId: p.id,
        status: result.ok ? 'ready' : 'error',
        chunksDone: 0, chunksTotal: 0,
        bytesDownloaded: result.ok ? p.bytes : 0, bytesTotal: p.bytes,
      },
    }))
    app.notify(result.ok ? `《${packTitle(p)}》已下载，可以离线学习了。` : `下载未完成：${result.message || result.code}`)
    refreshDownloaded()
  }

  const doRemove = async (p: PackManifestItem) => {
    await removeOfflinePack(p.id)
    // 删除后立刻把按钮退回「下载」，不等 IndexedDB 再绕一圈
    setDownloaded((prev) => prev.filter((x) => x.id !== p.id))
    refreshDownloaded()
    app.notify(`《${packTitle(p)}》已删除`)
  }

  return (
    <section data-testid="wordpack-library"
      className={compact ? 'rounded-2xl bg-white p-3' : 'rounded-3xl bg-white p-4 shadow-sm'}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-black text-ink">
            {filter === 'legacy' ? '官方精选 · 完整包' : '在线扩展词库包'}
          </h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            {filter === 'legacy'
              ? '内置词库原样保留；完整包下载后与内置词条取并集，旧词一个不丢。'
              : '每个等级一个完整大包，点一次下载整级；清单实时读取，进度只存本机。'}
          </p>
        </div>
        <button type="button" data-testid="wordpack-refresh" onClick={load}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
          <Icon name="refresh" size={16} />
        </button>
      </div>

      {loading && (
        <p data-testid="wordpack-loading" className="py-6 text-center text-[11px] text-muted">正在读取词库清单…</p>
      )}
      {!loading && !!error && (
        <div className="mt-3 rounded-xl bg-sun-50 px-3 py-3 text-center text-[11px] text-[#8a5b08]">
          {error}
          <button type="button" onClick={load} className="ml-2 font-bold underline">重试</button>
        </div>
      )}
      {!loading && !error && groups.length === 0 && (
        <p data-testid="wordpack-empty" className="py-6 text-center text-[11px] text-muted">
          当前语言暂无可下载词包（先运行 npm run build:offline-packs 生成清单）
        </p>
      )}

      <div className="mt-3 space-y-4">
        {groups.map(({ band, list }) => (
          <div key={band} data-testid={`wordpack-group-${band}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-black text-ink">{BAND_LABEL[band] || band}</h3>
              <Chip tone="slate" className="!px-2 !py-0.5 !text-[10px]">{list.length} 包</Chip>
            </div>
            <p className="mt-0.5 text-[10px] leading-relaxed text-muted">{BAND_NOTE[band] || ''}</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {list.map((p) => {
                const ready = readyIds.has(p.id)
                const pg = progress[p.id]
                const busy = !!pg && !['ready', 'error', 'paused'].includes(pg.status)
                const pct = pg?.bytesTotal
                  ? Math.min(100, Math.round(((pg.bytesDownloaded || 0) / pg.bytesTotal) * 100))
                  : 0
                return (
                  <div key={p.id} data-testid={`wordpack-card-${p.id}`}
                    className="rounded-2xl border border-brand-50 bg-[#fbfcff] p-3">
                    <div className="flex items-start gap-2">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                        <Icon name={p.kind === 'legacy' ? 'book' : 'dictionary'} size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12px] font-black text-ink">{packTitle(p)}</p>
                        <p className="mt-0.5 text-[10px] text-muted">
                          {p.count} 词 · {packSize(p)} · CEFR {p.level}
                        </p>
                        {!!p.shardsMerged && p.shardsMerged > 1 && (
                          <p className="mt-0.5 text-[9px] text-brand-600">
                            整级包 · 由 {p.shardsMerged} 个原分片合并，一次下完
                          </p>
                        )}
                      </div>
                      {p.kind === 'legacy' && (
                        <Chip tone="coral" className="!px-1.5 !py-0.5 !text-[9px]">旧词库升级</Chip>
                      )}
                    </div>

                    <div className="mt-3 flex items-center gap-2">
                      {busy ? (
                        <div data-testid={`wordpack-progress-${p.id}`} className="min-w-0 flex-1">
                          <div className="mb-1 flex justify-between text-[10px] font-bold text-brand-600">
                            <span>下载中…</span><span>{pct}%</span>
                          </div>
                          <ProgressBar value={pct / 100} />
                        </div>
                      ) : ready ? (
                        <>
                          <button type="button" data-testid={`wordpack-study-${p.id}`}
                            onClick={() => void startPackSession(app, p)}
                            className="btn-primary min-h-[44px] flex-1 !py-2 !text-[11px]">
                            <Icon name="play" size={13} />开始学习
                          </button>
                          <button type="button" data-testid={`wordpack-delete-${p.id}`}
                            onClick={() => void doRemove(p)}
                            aria-label={`删除 ${packTitle(p)}`}
                            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-brand-100 text-brand-600">
                            <Icon name="trash" size={15} />
                          </button>
                        </>
                      ) : (
                        <button type="button" data-testid={`wordpack-download-${p.id}`}
                          onClick={() => void doDownload(p)}
                          className="inline-flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl border border-brand-200 bg-white text-[11px] font-bold text-brand-600 transition active:scale-[0.98] hover:bg-brand-50">
                          <Icon name="download" size={14} />下载
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
