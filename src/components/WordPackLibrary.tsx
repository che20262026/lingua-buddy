/**
 * [二级词库中心 · 栏 B] 在线扩展词库包（整级大包，不再展示第 N 片）
 * ------------------------------------------------------------------
 * 只展示 CEFR A1–C2 整级包；旧词库升级下载界面已移除，
 * 老词库（初中3500 / 四级核心 …）一律作为内置词库直接读取。
 * 直接消费 public/offline-packs/manifest.json；三态按钮 下载 → 进度 → 开始学习。
 * 已下载包走 startPackSession 从包内取词；不新增 localStorage 键 / 底栏 / 直接 fetch。
 */
import { useEffect, useMemo, useState } from 'react'
import { useApp } from '../store/useAppStore'
import { startPackSession } from '../lib/wordLabFlow'
import { isCurrentDeck, setCurrentDeck } from '../lib/currentDeck'
import {
  listPackCatalog, downloadOfflinePack, listDownloaded, removeOfflinePack,
  type PackManifestItem, type PackProgress, type OfflinePackMeta,
} from '../services/offlinePackService'
import { Chip, Icon, ProgressBar } from './ui'

const BAND_NOTE = '按欧洲语言共同参考框架 A1–C2 分级，覆盖听到 / 读到的高频词。'
const RU_NOTE = 'OpenRussian 全量词库：A1–C2 六个整级大包，合计 58,821 词（含变位），一次下载整级离线学习。'

/** 旧版俄语小词包（仅 60 余词）：已下载过的用户提示升级，删除按 packId 精确级联，不影响新版大包 */
const LEGACY_RU_PACK_IDS = new Set(['ru-a1', 'ru-a2', 'pack-ru_a1', 'pack-ru_a2'])

const packTitle = (p: PackManifestItem) => p.title
  || (p.kind === 'openrussian' ? `俄语 ${p.level} · OpenRussian 全量` : `${p.level} 词库`)
const packSize = (p: PackManifestItem) => `${Math.max(1, Math.round(p.bytes / 1024))} KB`

export function WordPackLibrary({ lang }: { lang: 'en' | 'ru' }) {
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
      // 旧词库升级下载界面已移除：legacy 包绝不渲染
      // 俄语词库中心展示 OpenRussian 全量大包（kind=openrussian），不再只留旧的 60 词小包
      const kind = p.kind || 'cefr'
      if (kind === 'legacy') continue
      if (lang === 'ru' && kind !== 'openrussian') continue
      if (lang === 'en' && kind !== 'cefr') continue
      const list = byBand.get('CEFR') || []
      list.push(p)
      byBand.set('CEFR', list)
    }
    return [...byBand.entries()].map(([band, list]) => ({
      band,
      list: [...list].sort((a, b) => a.level.localeCompare(b.level) || a.id.localeCompare(b.id)),
    }))
  }, [catalog, lang])

  const readyIds = useMemo(
    () => new Set(downloaded.filter((p) => p.status === 'ready').map((p) => p.id)),
    [downloaded],
  )

  /** 旧版小包升级提示：检测用户此前下载过的 ru-a1/ru-a2 等小包，提示删除后换大包 */
  const legacyRuDownloaded = useMemo(
    () => (lang === 'ru' ? downloaded.filter((p) => p.status === 'ready' && LEGACY_RU_PACK_IDS.has(p.id)) : []),
    [downloaded, lang],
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
    // 引用失效：删的正是当前包则清掉统一引用，首页安全回退内置（不按等级强映射）
    app.update((prev) => {
      const cur = prev.deckSelection.current
      if (cur?.source !== 'offline' || cur.bookId !== p.id) return prev
      return { ...prev, deckSelection: { ...prev.deckSelection, current: undefined } }
    })
    refreshDownloaded()
    app.notify(`《${packTitle(p)}》已删除`)
  }

  return (
    <section data-testid="wordpack-library"
      className="rounded-3xl bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-black text-ink">在线扩展词库包</h2>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
            每个等级一个完整大包，点一次下载整级；清单实时读取，进度只存本机。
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

      {legacyRuDownloaded.length > 0 && (
        <div data-testid="wordpack-legacy-notice" role="status"
          className="mt-3 rounded-2xl border border-sun-200 bg-sun-50 px-3 py-2.5 text-[11px] leading-relaxed text-[#8a5b08]">
          <span className="font-bold">检测到旧版俄语小词包（每包仅 60 余词）：</span>
          下方 OpenRussian 大包（合计 58,821 词）已上线。点旧包旁的删除按钮即可安全移除，不会误删新包数据。
        </div>
      )}

      <div className="mt-3 space-y-4">
        {groups.map(({ band, list }) => (
          <div key={band} data-testid={`wordpack-group-${band}`}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-black text-ink">CEFR 整级扩展包</h3>
              <Chip tone="slate" className="!px-2 !py-0.5 !text-[10px]">{list.length} 包</Chip>
            </div>
            <p className="mt-0.5 text-[10px] leading-relaxed text-muted">{lang === 'ru' ? RU_NOTE : BAND_NOTE}</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {list.map((p) => {
                const ready = readyIds.has(p.id)
                const isCurrent = isCurrentDeck(app.data.deckSelection, 'offline', p.id)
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
                        <Icon name="dictionary" size={17} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <p className="truncate text-[12px] font-black text-ink">{packTitle(p)}</p>
                          {isCurrent && <Chip tone="mint" className="!px-2 !py-0.5 !text-[10px]">当前词库</Chip>}
                        </div>
                        <p className="mt-0.5 text-[10px] text-muted">
                          {p.count} 词 · {packSize(p)} · CEFR {p.level}
                        </p>
                        {!!p.shardsMerged && p.shardsMerged > 1 && (
                          <p className="mt-0.5 text-[9px] text-brand-600">
                            整级包 · 由 {p.shardsMerged} 个原分片合并，一次下完
                          </p>
                        )}
                      </div>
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
                          <button type="button" data-testid={`wordpack-select-${p.id}`}
                            onClick={() => {
                              app.update((prev) => ({
                                ...prev,
                                deckSelection: setCurrentDeck(prev.deckSelection, {
                                  source: 'offline', bookId: p.id, lang: p.lang,
                                  name: packTitle(p), level: p.level, wordCount: p.count,
                                }),
                              }))
                              app.notify(`已把《${packTitle(p)}》设为当前词库`)
                            }}
                            className="btn-ghost min-h-[44px] !py-2 !text-[11px]">
                            {isCurrent ? '已设为当前' : '设为当前'}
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
