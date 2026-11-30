/**
 * [全局返回] 非顶级页面左上角的统一返回按钮。
 *
 * 设计约束：
 *   - 点击走 useAppStore.goBack()（等价于 navigate 上一级），不硬编码任何 view
 *   - 热区 ≥44×44px（移动端可点）
 *   - 只用既有 Icon name="left"，不引新图标库；不新增底部导航项
 *   - 根视图不显示（Layout 按 isRootView 控制）
 */
import { useApp } from '../store/useAppStore'
import { Icon } from './ui'
import { cn } from '../lib/utils'

export interface AppBackButtonProps {
  /** 附加类名（用于融进子页面自己的 header 视觉） */
  className?: string
  /** 无障碍标签；缺省用通用「返回上一页」 */
  label?: string
}

export function AppBackButton({ className, label = '返回上一页' }: AppBackButtonProps) {
  const { goBack } = useApp()
  return (
    <button type="button" data-testid="app-back" aria-label={label} title={label}
      onClick={goBack}
      className={cn(
        'inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-2xl',
        'bg-brand-50 text-brand-600 transition hover:bg-brand-100 active:scale-95',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500',
        className,
      )}>
      <Icon name="left" size={18} />
    </button>
  )
}
