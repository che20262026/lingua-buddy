/**
 * [大肥鱼长短期记忆] 设置页「对话档案 · 鱼的记忆」
 * ------------------------------------------------------------------
 * 逐条鱼展示 IndexedDB 里的压缩摘要与更新时间，支持单条清除。
 * 清除后该角色下次聊天不再携带摘要，相当于「洗脑」重新开始。
 * 不新增 localStorage 键，不占底部导航，不改任何既有设置项。
 */
import { useEffect, useState } from 'react'
import { FAT_FISH_CHARACTERS } from '../data/fatFishCharacters'
import {
  deleteFreeTalkMemory, listFreeTalkMemories, type FreeTalkMemoryRecord,
} from '../lib/freetalkMemoryDb'
import { SettingsGroup, SettingsInline, SettingsRow } from './SettingsBits'

export function FreeTalkMemorySettings({ notify }: { notify: (message: string) => void }) {
  const [records, setRecords] = useState<FreeTalkMemoryRecord[]>([])

  useEffect(() => {
    let alive = true
    void listFreeTalkMemories().then((list) => { if (alive) setRecords(list) })
    return () => { alive = false }
  }, [])

  const doDelete = async (characterId: string, name: string) => {
    const ok = await deleteFreeTalkMemory(characterId)
    setRecords((prev) => prev.filter((r) => r.characterId !== characterId))
    notify(ok ? `已清除${name}的记忆，下次聊天它就不认识你啦。` : '记忆清除失败，请稍后再试。')
  }

  return (
    <SettingsGroup title="对话档案 · 鱼的记忆" testId="freetalk-memory-settings">
      <SettingsRow icon="fish" iconTone="blue" title="鱼的记忆"
        subtitle="聊得久了，鱼会把旧事压成一小段记忆；清掉之后，它就从零开始认识你。" />
      <SettingsInline>
        <div data-testid="freetalk-memory-list" className="space-y-2">
          {FAT_FISH_CHARACTERS.map((c) => {
            const record = records.find((r) => r.characterId === c.id)
            return (
              <div key={c.id} data-testid={`freetalk-memory-${c.id}`}
                className="rounded-2xl border border-brand-50 bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-bold text-ink">{c.name}</p>
                  <button type="button" data-testid={`freetalk-memory-delete-${c.id}`}
                    onClick={() => void doDelete(c.id, c.name)}
                    className="min-h-[44px] shrink-0 rounded-xl border border-coral-100 bg-coral-100/50 px-3 text-[11px] font-bold text-coral-600 transition hover:bg-coral-100">
                    清除这条鱼的记忆
                  </button>
                </div>
                <p data-testid={`freetalk-memory-summary-${c.id}`}
                  className="mt-1 text-[11px] leading-relaxed text-muted">
                  {record?.summary ? record.summary : '这条鱼还没记住你。'}
                </p>
                {record && (
                  <p className="mt-1 text-[10px] text-muted/70">
                    更新于 {new Date(record.updatedAt).toLocaleString('zh-CN')}
                  </p>
                )}
              </div>
            )
          })}
        </div>
      </SettingsInline>
    </SettingsGroup>
  )
}
