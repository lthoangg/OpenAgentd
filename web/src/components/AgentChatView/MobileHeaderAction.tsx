import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBadgeBump } from '@/components/ui/swap'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { PhoneBarButton } from '@/components/phone/PhoneNavBar'
import { shortChangeCount } from './useWorkspaceChangeCount'

/**
 * An action in the narrow layout's header (the Review panel). On a phone
 * it is a ``PhoneBarButton``, as every bar button, with no tooltip; a
 * narrow mouse window keeps the 14px glyph.
 */
export function MobileHeaderAction({
  Icon,
  label,
  onClick,
  active = false,
  disabled = false,
  badge = 0,
  tooltip,
}: {
  Icon: LucideIcon
  label: string
  onClick?: () => void
  active?: boolean
  disabled?: boolean
  badge?: number
  /** Tooltip text when it should say more than the label. */
  tooltip?: string
}) {
  const phone = useIsPhone()
  const badgeRef = useBadgeBump<HTMLSpanElement>(badge)
  // Before the icon, so the icon keeps its place as the number comes and goes.
  const count = badge > 0 && (
    <span ref={badgeRef} className="font-mono phone:font-sans text-meta tabular-nums">{shortChangeCount(badge)}</span>
  )
  if (phone) {
    return (
      <PhoneBarButton label={label} onClick={onClick} disabled={disabled || !onClick} aria-pressed={active} className={cn(badge > 0 && 'w-auto! gap-1.5 px-2.5')}>
        {count}
        <Icon aria-hidden="true" />
      </PhoneBarButton>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="quiet"
            size="icon-sm"
            onClick={onClick}
            disabled={disabled || !onClick}
            aria-pressed={active}
            className={cn('relative touch-hit', badge > 0 && 'w-auto! gap-1.5 px-2!', active && 'bg-(--bg-key) text-(--color-text)')}
            aria-label={label}
          >
            {count}
            <Icon size={14} aria-hidden="true" className="size-3.5" />
          </Button>
        }
      />
      <TooltipContent>{tooltip ?? label}</TooltipContent>
    </Tooltip>
  )
}
