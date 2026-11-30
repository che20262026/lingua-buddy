/**
 * [阶段 5 · 合规展示] 设置页：离线包存储管理 + 许可与来源
 * ------------------------------------------------------------------
 * - 存储管理：已下载包、占用字节、删除；删除级联清三表（走 service）
 * - 许可与来源：动态展示 attribution.json，CC BY 4.0 署名常驻；
 *   网络失败回退内置常量，绝不因断网丢失署名（合规红线）
 * - 不新增底部导航；不新增 localStorage 键；不用原生 dialog。
 */
import { useEffect, useState } from 'react'
import {
  listDownloaded, removeOfflinePack, loadAttribution,
} from '../services/offlinePackService'
import type { OfflinePackMeta } from '../services/offlinePackTypes'
import type { AttributionDoc } from '../data/offlinePackAttribution'
import { SettingsGroup } from './SettingsBits'
import { Icon } from './ui'

export function OfflinePackSettings({ notify }: { notify: (message: string) => void }) {
  const [packs, setPacks] = useState<OfflinePackMeta[]>([])
  const [attr, setAttr] = useState<AttributionDoc | null>(null)
  const [showLicense, setShowLicense] = useState(false)

  useEffect(() => {
    let alive = true
    void listDownloaded().then((l) => { if (alive) setPacks(l) })
    void loadAttribution().then((a) => { if (alive) setAttr(a) })
    return () => { alive = false }
  }, [])

  const totalBytes = packs.reduce((s, p) => s + p.bytes, 0)

  return (
    <>
      <SettingsGroup title="离线包存储管理">
        <div data-testid="offpack-storage" className="space-y-2">
          <p className="text-[11px] text-muted">
            已下载 {packs.length} 个词包 · 占用 {Math.round(totalBytes / 1024)} KB（存于本机 IndexedDB，断网可查）
          </p>
          {packs.length === 0 && (
            <p className="rounded-xl bg-brand-50/50 px-3 py-2 text-[10px] text-muted">
              还没有下载词包。去「词场 → 离线词库」或「查询 → 离线词典」下载。
            </p>
          )}
          {packs.map((p) => (
            <div key={p.id} data-testid={`offpack-row-${p.id}`} className="flex items-center gap-2 rounded-xl border border-brand-50 px-3 py-2">
              <span className="flex-1 truncate text-[11px] font-bold text-ink">
                {p.lang.toUpperCase()} · {p.level} · {p.count} 词 · {Math.round(p.bytes / 1024)} KB
              </span>
              <button type="button" data-testid={`offpack-delete-${p.id}`}
                onClick={() => { void removeOfflinePack(p.id).then(() => {
                  setPacks((prev) => prev.filter((x) => x.id !== p.id))
                  notify('词包已删除')
                }) }}
                className="inline-flex min-h-[44px] items-center rounded-xl border border-brand-100 px-3 text-[10px] font-bold text-brand-600">
                删除
              </button>
            </div>
          ))}
          <button type="button" data-testid="offpack-license-toggle"
            onClick={() => setShowLicense((v) => !v)}
            aria-expanded={showLicense}
            className="inline-flex min-h-[44px] w-full items-center gap-2 rounded-xl bg-brand-50 px-3 text-[11px] font-bold text-brand-600">
            <Icon name="book" size={14} />{showLicense ? '收起许可与来源' : '查看许可与来源'}
          </button>
          {showLicense && attr && (
            <div data-testid="offpack-license" className="space-y-2 rounded-xl bg-white p-3">
              {attr.sources.map((s) => (
                <div key={s.id} data-testid={`offpack-license-${s.id}`} className="border-b border-brand-50 pb-2 last:border-0">
                  <p className="text-[11px] font-bold text-ink">{s.name || s.id}</p>
                  <p className="text-[10px] text-muted">许可：{s.license}{s.licenseUrl ? ` · ${s.licenseUrl}` : ''}</p>
                  {s.attribution && <p className="mt-1 text-[10px] font-semibold text-brand-600">署名：{s.attribution}</p>}
                  <p className="mt-0.5 text-[9px] leading-relaxed text-muted">修改：{s.modifications}</p>
                  <a href={s.url} target="_blank" rel="noopener noreferrer"
                    className="mt-1 inline-block text-[10px] font-bold text-brand-600 underline">数据源</a>
                </div>
              ))}
              {attr.excluded.length > 0 && (
                <p data-testid="offpack-license-excluded" className="text-[9px] leading-relaxed text-muted">
                  已排除授权不明来源：{attr.excluded.map((x) => x.id).join('、')}（不用于正式词包）
                </p>
              )}
            </div>
          )}
        </div>
      </SettingsGroup>
    </>
  )
}
