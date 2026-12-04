/* ================================================================
 * 文化页「今日更新视频」列表区
 *
 * 数据来自 public/culture-latest.json（失败回退 bundle 快照），
 * 恒定 20 条、按发布日期降序。点击只在应用内弹出播放器 Modal，
 * 不直接跳外链；原有 openVideo → navigate('watch') 链路一行不改。
 * ================================================================ */

import type { CultureLatestItem } from '../lib/cultureLatest'
import { Icon } from './ui'

const PLATFORM_LABEL: Record<CultureLatestItem['sourcePlatform'], string> = {
  ted: 'TED',
  youtube: 'YouTube',
}

export function CultureLatestSection({
  items, source, onPlay,
}: {
  items: CultureLatestItem[]
  source: 'remote' | 'snapshot'
  onPlay: (item: CultureLatestItem) => void
}) {
  if (!items.length) return null
  return (
    <section data-testid="culture-latest-section" className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 px-1">
        <h2 className="text-[13px] font-black text-ink">今日更新视频</h2>
        <span className="text-[10px] font-semibold text-muted">
          {items.length} 条 · {source === 'remote' ? '实时清单' : '离线快照'}
        </span>
      </div>
      <p className="rounded-xl bg-mint-100/60 px-3 py-2 text-[10px] leading-relaxed text-brand-700">
        每天同步官方公开来源的视频元数据，只保留最新 20 条。点卡片在应用内播放；若原作者禁止嵌入，会给出官方原页面入口。
      </p>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {items.map((item) => (
          <button key={item.id} type="button"
            data-testid={`culture-latest-card-${item.id}`}
            onClick={() => onPlay(item)}
            className="cf-feed-block cf-video-card flex w-full items-center gap-3 rounded-3xl border border-white/80 bg-white/92 p-3 text-left shadow-card transition hover:border-brand-200">
            <span className="relative flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-brand-500 to-brand-800 text-white">
              {item.cover && (
                <img src={item.cover} alt="" loading="lazy" referrerPolicy="no-referrer"
                  className="absolute inset-0 h-full w-full object-cover" />
              )}
              <span className="absolute inset-0 bg-ink/25" />
              <Icon name="play" size={20} className="relative z-[1]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="en-text block truncate text-[13px] font-bold text-ink">{item.title}</span>
              <span className="mt-0.5 block truncate text-[11px] text-muted">
                {item.publishDate.slice(0, 10)} · {PLATFORM_LABEL[item.sourcePlatform]}
              </span>
              <span className="mt-1.5 block text-[10px] font-semibold text-brand-500">
                {item.embedUrl ? '应用内播放' : '官方原页面观看'}
              </span>
            </span>
            <Icon name="right" size={15} className="shrink-0 text-muted" />
          </button>
        ))}
      </div>
    </section>
  )
}
