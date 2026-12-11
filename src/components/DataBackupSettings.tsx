/**
 * 数据备份设置卡 —— 把本机全部数据导出成 JSON
 * ------------------------------------------------------------------
 * 健壮性巡检补齐：此前设置页只有「清空数据」没有「导出备份」，
 * 鱼的记忆 / CET 真题 / 离线包等 IndexedDB 数据完全无法带走。
 * 本卡只读导出，不写任何 localStorage 键、不碰 XP。
 */

import { useState } from 'react'
import { KEYS } from '../lib/storage'
import {
  BACKUP_STORES, backupFileName, collectBackup, downloadBackup, serializeBackup,
  type BackupPayload,
} from '../lib/dataBackup'
import { SettingsGroup, SettingsInline, SettingsRow } from './SettingsBits'
import { Icon } from './ui'

export interface DataBackupSettingsProps {
  notify?: (message: string) => void
}

export function DataBackupSettings({ notify }: DataBackupSettingsProps) {
  const [busy, setBusy] = useState(false)
  const [summary, setSummary] = useState('')

  const onExport = async () => {
    if (busy) return
    setBusy(true)
    setSummary('正在收集本机数据…')
    try {
      const payload: BackupPayload = await collectBackup(Object.values(KEYS))
      const json = serializeBackup(payload)
      const now = new Date(payload.exportedAt)
      const ok = downloadBackup(json, backupFileName(now))
      const dbTables = Object.values(payload.indexedDB).reduce((n, tables) => n + Object.keys(tables).length, 0)
      if (ok) {
        const totalRecords = Object.values(payload.counts).reduce((n, c) => n + c, 0)
        const warn = payload.warnings.length ? `；${payload.warnings.length} 项未能读取（详见备份文件 warnings）` : ''
        setSummary(`已导出 ${Object.keys(payload.localStorage).length} 项设置 + ${dbTables} 张数据表（${totalRecords} 条记录）${warn}`)
        notify?.('备份文件已开始下载，请妥善保存。')
      } else {
        /* 下载能力被拦（隐私模式 / 内嵌 WebView）：明确提示，绝不假装成功 */
        setSummary('当前环境无法触发文件下载，请换用系统浏览器再试。')
        notify?.('备份下载失败，请换用系统浏览器。')
      }
    } catch (err) {
      setSummary(`备份失败：${err instanceof Error ? err.message : '未知错误'}，学习数据未受影响。`)
      notify?.('备份失败，学习数据未受影响。')
    } finally {
      setBusy(false)
    }
  }

  const dbNames = Array.from(new Set(BACKUP_STORES.map((s) => s.db)))

  return (
    <SettingsGroup title="数据备份" testId="data-backup-group">
      <SettingsRow
        icon="download"
        iconTone="mint"
        title="导出备份 JSON"
        subtitle="把全部学习数据保存到本机，换设备时可原样恢复。"
        onClick={() => void onExport()}
        disabled={busy}
        testId="data-backup-export"
      />
      <SettingsInline>
        <div className="space-y-2 text-[11px] leading-relaxed text-muted">
          <p className="flex items-start gap-1.5">
            <Icon name="info" size={13} />
            <span>包含 {Object.values(KEYS).length} 项本地记录与 {dbNames.length} 个数据库（{BACKUP_STORES.length} 张表）：鱼的记忆、CET 真题记录与进度、离线词库包、离线词典、OCR 缓存、书籍与文化长文。</span>
          </p>
          <p>听力音频已列入清单但不导出二进制内容，换设备后可在真题页按需重新下载。</p>
          {summary ? (
            <p className="rounded-lg bg-mint-50 px-2 py-1.5 text-mint-700" data-testid="data-backup-summary">{summary}</p>
          ) : null}
          <p>备份只读取本机数据，不上传、不联网。清空数据前建议先导出一份。</p>
        </div>
      </SettingsInline>
    </SettingsGroup>
  )
}
