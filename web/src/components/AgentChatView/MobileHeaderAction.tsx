import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBadgeBump } from '@/components/ui/swap'
import { cn } from '@/lib/utils'
import { useIsPhone } from '@/hooks/use-is-phone'
import { PhoneBarButton } from '@/components/phone/PhoneNavBar'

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
  const badgeDot = badge > 0 && (
    <span ref={badgeRef} className="absolute right-0.5 top-0.5 min-w-3.5 rounded-full bg-(--color-accent) px-1 text-center font-mono phone:font-sans text-meta leading-3.5 text-(--bg-page)">
      {badge > 9 ? '9+' : badge}
    </span>
  )
  if (phone) {
    return (
      <PhoneBarButton label={label} onClick={onClick} disabled={disabled || !onClick} aria-pressed={active}>
        <Icon aria-hidden="true" />
        {badgeDot}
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
            className={cn('relative touch-hit', active && 'bg-(--bg-key) text-(--color-text)')}
            aria-label={label}
          >
            <Icon size={14} aria-hidden="true" className="size-3.5" />
            {badgeDot}
          </Button>
        }
      />
      <TooltipContent>{tooltip ?? label}</TooltipContent>
    </Tooltip>
  )
}
