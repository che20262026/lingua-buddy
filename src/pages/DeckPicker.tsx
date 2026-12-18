import { useState } from 'react'
import { useApp } from '../store/useAppStore'
import { DECK_IDS, DECK_META, CHINA_DECK_IDS, RUSSIAN_DECK_IDS_ALL } from '../data/wordDecks'
import { remainingQuota, startWordSession } from '../lib/wordLabFlow'
import { builtinRef, isCurrentDeck, setCurrentDeck } from '../lib/currentDeck'
import { WordPackLibrary } from '../components/WordPackLibrary'
import { CustomWordbookLibrary } from '../components/CustomWordbookLibrary'
import { Card, Chip, Icon, SectionTitle } from '../components/ui'
import type { DeckId } from '../wordLabTypes'

/**
 * 二级「词库中心」：栏 A 内置词库（老词库原样保留，直接当内置读取），
 * 栏 B 在线扩展（CEFR 整级包），栏 C 自定义词库（本机录入 + AI 补全）。
 * 三栏条件渲染，不把其他栏塞进 DOM 冒充隐藏；底栏 7 项不变。
 */
export function DeckPicker() {
  const app = useApp()
  const { data } = app
  const [tab, setTab] = useState<'builtin' | 'packs' | 'custom'>('builtin')
  const remaining = remainingQuota(data.wordDailyQuota)
  const quotaFull = remaining <= 0
  /** [多语言] 俄语词库区块只在当前语言为 ru 时显示；英语 7 库区块原样不动 */
  const showRussian = (data.settings.wordLanguage ?? 'en') === 'ru'

  const counts: Record<string, number> = {}
  for (const p of Object.values(data.wordProgress.words)) {
    counts[p.deckId] = (counts[p.deckId] || 0) + 1
  }

  return (
    <div className="animate-in space-y-5">
      <div>
        <h1 className="font-display text-lg font-black text-ink">词库中心</h1>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted">
          内置词库、在线扩展包与自定义词库分区管理；换库不丢失已学进度。
        </p>
        <div role="toolbar" aria-label="词库分类" className="mt-3 flex gap-2 rounded-2xl bg-white p-1.5 shadow-sm">
          <button type="button" data-testid="deckcenter-tab-builtin" aria-pressed={tab === 'builtin'}
            onClick={() => setTab('builtin')}
            className={`min-h-[44px] flex-1 rounded-xl text-[12px] font-bold transition ${tab === 'builtin' ? 'bg-brand-500 text-white' : 'text-brand-600'}`}>
            内置词库
          </button>
          <button type="button" data-testid="deckcenter-tab-packs" aria-pressed={tab === 'packs'}
            onClick={() => setTab('packs')}
            className={`min-h-[44px] flex-1 rounded-xl text-[12px] font-bold transition ${tab === 'packs' ? 'bg-brand-500 text-white' : 'text-brand-600'}`}>
            在线扩展词库包
          </button>
          <button type="button" data-testid="deckcenter-tab-custom" aria-pressed={tab === 'custom'}
            onClick={() => setTab('custom')}
            className={`min-h-[44px] flex-1 rounded-xl text-[12px] font-bold transition ${tab === 'custom' ? 'bg-brand-500 text-white' : 'text-brand-600'}`}>
            自定义词库
          </button>
        </div>
      </div>

      {tab === 'builtin' && (<>
      <Card>
        <SectionTitle title="挑一个词库" subtitle="7 个分级词库，按分片加载；换库不会丢失已学词进度。"
          right={<Chip tone={quotaFull ? 'sun' : 'mint'}>{quotaFull ? '今日新词已满' : `今日还可学 ${remaining} 个`}</Chip>} />
        <div className="grid gap-2.5 sm:grid-cols-2">
          {DECK_IDS.map((id: DeckId) => {
            const meta = DECK_META[id]
            const learned = counts[id] || 0
            const selected = isCurrentDeck(data.deckSelection, 'builtin', id)
            return (
              <div key={id}
                className={`rounded-2xl border p-3.5 transition ${selected ? 'border-brand-300 bg-brand-50/60' : 'border-white/80 bg-white/70'}`}>
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-xl shadow-soft">{meta.emblem}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="font-display text-sm font-black text-ink">{meta.name}</p>
                      {selected && <Chip tone="brand">当前</Chip>}
                    </div>
                    <p className="mt-0.5 text-[11px] text-muted">{meta.subtitle}</p>
                    <p className="mt-1 text-[10px] leading-relaxed text-muted">
                      分片大小 {meta.shardSize} 词 · 已开始 {learned} 词
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button type="button" disabled={quotaFull} onClick={() => startWordSession(app, id)}
                    className="btn-primary flex-1 !py-2 !text-[11px] disabled:opacity-40">
                    <Icon name="cards" size={13} />{quotaFull ? '今日已满' : '开始学习'}
                  </button>
                  <button type="button" onClick={() => {
                    app.update((prev) => ({ ...prev, deckSelection: setCurrentDeck(prev.deckSelection, builtinRef(id), id) }))
                    /** [成长系统] 选库是 0 XP 标记事件，只驱动「换一片矿区」等广度成就 */
                    app.awardXp({
                      id: `wordlab:deck:${id}:selected`,
                      source: 'wordlab', action: 'deck_selected', amount: 0, meta: { internal: true },
                    })
                    app.notify(`已切换到「${meta.name}」`)
                  }} className="btn-ghost !py-2 !text-[11px]">设为当前</button>
                </div>
              </div>
            )
          })}
        </div>
      </Card>

      {/* [多语言] 俄语 ТРКИ 分级词库：当前语言为 ru 时显示，复用同一套五步闭环 */}
      {showRussian && (
        <Card testId="russian-decks">
          <SectionTitle title="俄语词库 · Русский" subtitle="ТРКИ / CEFR 分级；ru-RU 发音与西里尔软键盘，进度独立标记。"
            right={<Chip tone="brand">{RUSSIAN_DECK_IDS_ALL.length} 个词库</Chip>} />
          <div className="grid gap-2.5 sm:grid-cols-2">
            {RUSSIAN_DECK_IDS_ALL.map((id: DeckId) => {
              const meta = DECK_META[id]
              const learned = counts[id] || 0
              const selected = isCurrentDeck(data.deckSelection, 'builtin', id)
              return (
                <div key={id} data-testid={`russian-deck-${id}`}
                  className={`rounded-2xl border p-3.5 transition ${selected ? 'border-brand-300 bg-brand-50/60' : 'border-white/80 bg-white/70'}`}>
                  <div className="flex items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-xl shadow-soft">{meta.emblem}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="font-display text-sm font-black text-ink">{meta.name}</p>
                        {selected && <Chip tone="brand">当前</Chip>}
                      </div>
                      <p className="mt-0.5 text-[11px] text-muted">{meta.subtitle}</p>
                      <p className="mt-1 text-[10px] leading-relaxed text-muted">分片大小 {meta.shardSize} 词 · 已开始 {learned} 词</p>
                    </div>
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button type="button" disabled={quotaFull} onClick={() => startWordSession(app, id)}
                      className="btn-primary flex-1 !py-2 !text-[11px] disabled:opacity-40">
                      <Icon name="cards" size={13} />{quotaFull ? '今日已满' : '开始学习'}
                    </button>
                    <button type="button" onClick={() => {
                      app.update((prev) => ({ ...prev, deckSelection: setCurrentDeck(prev.deckSelection, builtinRef(id), id) }))
                      app.notify(`已切换到「${meta.name}」`)
                    }} className="btn-ghost !py-2 !text-[11px]">设为当前</button>
                  </div>
                </div>
              )
            })}
          </div>
        </Card>
      )}

      {/* [China Learner Track] 两个场景词包：并列注册，复用同一套五步闭环 */}
      <Card testId="china-track-packs">
        <SectionTitle title="场景词包 · China Learner Track"
          subtitle="标记 source: china_track；来自轨道 D 的纠偏搭配与轨道 C 的开口核心表达，五步学习法完全不变。"
          right={<Chip tone="coral">{CHINA_DECK_IDS.length} 个词包</Chip>} />
        <div className="grid gap-2.5 sm:grid-cols-2">
          {CHINA_DECK_IDS.map((id: DeckId) => {
            const meta = DECK_META[id]
            const learned = counts[id] || 0
            const selected = isCurrentDeck(data.deckSelection, 'builtin', id)
            return (
              <div key={id} data-testid={`china-pack-${id}`}
                className={`rounded-2xl border p-3.5 transition ${selected ? 'border-brand-300 bg-brand-50/60' : 'border-white/80 bg-white/70'}`}>
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-xl shadow-soft">{meta.emblem}</span>
                  <div className="min-w-0">
                    <p className="font-display text-sm font-black text-ink">{meta.name}</p>
                    <p className="mt-0.5 text-[10px] text-muted">{meta.subtitle}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <Chip tone="coral" className="!px-2 !py-0.5 !text-[10px]">source: {meta.source}</Chip>
                      <Chip tone="slate" className="!px-2 !py-0.5 !text-[10px]">已开始 {learned} 条</Chip>
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-[10px] leading-relaxed text-muted">
                  释义是「地道搭配注释」而非中文直译；完成后同样进入艾宾浩斯阶梯与 SM-2 队列。
                </p>
                <button type="button" disabled={quotaFull} onClick={() => startWordSession(app, id)}
                  className="btn-primary mt-2.5 w-full !py-2 !text-[11px] disabled:opacity-40">
                  <Icon name="cards" size={13} />{quotaFull ? '今日已满' : '开始学习这个词包'}
                </button>
              </div>
            )
          })}
        </div>
      </Card>

      <div className="rounded-2xl bg-white/60 p-4 text-center text-[11px] leading-relaxed text-muted">
        词表来自公开考试大纲的事实性词频清单；释义自行改写，例句为自建模板句；配图走离线 SVG / emoji 兜底，零网络请求。
        China Learner Track 场景词包全部原创，来源与许可分层见 README 第十九章。
      </div>
      </>)}

      {tab === 'packs' && (
        <WordPackLibrary lang={showRussian ? 'ru' : 'en'} />
      )}

      {tab === 'custom' && (
        <CustomWordbookLibrary lang={showRussian ? 'ru' : 'en'} />
      )}
    </div>
  )
}
