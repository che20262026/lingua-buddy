/**
 * [CET 真题] 底部悬浮操作栏（Floating Action Bar）
 * ---------------------------------------------------------------
 * 固定在全局 TabBar 上方，不占用也不改动 7 项底栏：
 * - role="toolbar" 的 div，绝不使用 <nav>（冒烟硬锁 nav button === 7）。
 * - 听力态：播放/暂停 + 进度 + 倍速(0.8/1/1.25)；右侧上一题/下一题。
 * - 阅读/翻译态：左侧第 X 题 / 共 Y 题；右侧上一题/下一题或提交答案。
 * - 折叠态：缩为一个小圆球，点击展开；折叠状态只存组件 state，不新增任何键。
 * - safe-area：padding-bottom: env(safe-area-inset-bottom)，iPhone 小白条不遮挡。
 * - 音源唯一来自随真题包静默下载并存入 cet_audio_blobs 的 Blob；无任何文件选择入口。
 */
import { useState } from 'react'
import { Icon } from './ui'
import type { CetExamPart } from '../services/cetExamPackTypes'
import {
  CET_PLAYBACK_RATES, formatAudioTime,
  type AudioPlayerState, type CETPlaybackRate,
} from '../lib/useAudioPlayer'

export interface CetActionBarProps {
  part: CetExamPart
  currentIndex: number
  total: number
  onPrev: () => void
  onNext: () => void
  onSubmit: () => void
  /** useAudioPlayer 的句柄；只使用从 IndexedDB Blob 载入的对象 URL */
  player: {
    state: AudioPlayerState
    toggle: () => void
    seek: (ratio: number) => void
    setRate: (rate: CETPlaybackRate) => void
  }
  /** 按 audioId 查本地音频的状态，决定提示文案 */
  audioPhase?: 'none' | 'loading' | 'ready' | 'missing'
  audioMessage?: string
}

export function CetActionBar({
  part, currentIndex, total, onPrev, onNext, onSubmit,
  player, audioPhase = 'none', audioMessage = '',
}: CetActionBarProps) {
  const [collapsed, setCollapsed] = useState(false)
  const isListening = part === 'listening'
  const { state } = player
  const last = currentIndex >= total - 1
  const pct = state.duration > 0 ? Math.min(100, Math.round((state.currentTime / state.duration) * 100)) : 0

  if (collapsed) {
    return (
      <div className="cet-action-bar cet-action-bar--collapsed" role="toolbar" aria-label="答题操作栏（已折叠）"
        data-testid="cet-action-bar-collapsed">
        <button type="button" onClick={() => setCollapsed(false)}
          className="cet-bar-orb" aria-label="展开答题操作栏" data-testid="cet-bar-expand">
          <Icon name="down" size={18} className="rotate-180" />
        </button>
      </div>
    )
  }

  return (
    <div className="cet-action-bar" role="toolbar" aria-label="答题操作栏" data-testid="cet-action-bar">
      <div className="cet-bar-row">
        {isListening ? (
          <>
            <button type="button" onClick={player.toggle}
              className="cet-bar-play" aria-label={state.playing ? '暂停音频' : '播放音频'}
              data-testid="cet-bar-play" title={state.playing ? '暂停' : '播放'}>
              {state.playing
                ? <span className="cet-bar-pause-glyph" aria-hidden="true"><i /><i /></span>
                : <Icon name="play" size={18} />}
            </button>
            <div className="cet-bar-progress" role="slider" aria-label="播放进度"
              aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
              tabIndex={0} data-testid="cet-bar-progress"
              onClick={(e) => {
                const box = e.currentTarget.getBoundingClientRect()
                if (box.width > 0) player.seek((e.clientX - box.left) / box.width)
              }}>
              <div className="cet-bar-progress-fill" style={{ width: `${pct}%` }} />
            </div>
            <span className="cet-bar-time" data-testid="cet-bar-time">
              {formatAudioTime(state.currentTime)} / {formatAudioTime(state.duration)}
            </span>
          </>
        ) : (
          <span className="cet-bar-counter" data-testid="cet-bar-counter">
            第 {currentIndex + 1} 题 / 共 {total} 题
          </span>
        )}
      </div>

      {isListening && (
        <div className="cet-bar-sub">
          <div className="cet-bar-rates" role="group" aria-label="播放倍速" data-testid="cet-bar-rates">
            {CET_PLAYBACK_RATES.map((r) => (
              <button key={r} type="button" onClick={() => player.setRate(r)}
                className={`cet-bar-rate ${state.rate === r ? 'is-active' : ''}`}
                aria-pressed={state.rate === r} data-testid={`cet-bar-rate-${r}`}>
                {r}x
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="cet-bar-actions">
        {isListening && (
          <span className="cet-bar-hint" data-testid="cet-bar-hint">
            {audioPhase === 'loading' ? (audioMessage || '正在下载听力音频…')
              : state.ready ? '本地音频已就绪（断网可听）'
                : audioPhase === 'missing' ? (audioMessage || '音频缺失，请重新下载真题包')
                  : audioPhase === 'none' ? '该套暂无配套音频' : '音频来自已下载的真题包'}
            {state.error && <span className="cet-bar-error"> · {state.error}</span>}
          </span>
        )}
        <button type="button" onClick={onPrev} disabled={currentIndex <= 0}
          className="cet-bar-nav" data-testid="cet-bar-prev">上一题</button>
        {!last ? (
          <button type="button" onClick={onNext}
            className="cet-bar-nav cet-bar-nav--primary" data-testid="cet-bar-next">下一题</button>
        ) : (
          <button type="button" onClick={onSubmit}
            className="cet-bar-nav cet-bar-nav--primary" data-testid="cet-bar-submit">提交答案</button>
        )}
        <button type="button" onClick={() => setCollapsed(true)}
          className="cet-bar-fold" aria-label="折叠答题操作栏" data-testid="cet-bar-fold">
          <Icon name="down" size={16} />
        </button>
      </div>
    </div>
  )
}
