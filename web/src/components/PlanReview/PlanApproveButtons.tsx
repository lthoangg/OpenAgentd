/**
 * The two answers to a plan, drawn by whichever place answers it (one place
 * at a time, see ``plan-surface``): Approve, and — when the plan has a Done
 * when to check against — Approve and keep going, which starts a goal with
 * the real turn count in its name. The count is changed from the button's
 * own ⌄ (a small popover with the turns and what keeping going means), so
 * it shows once. Settings → Chats' "keep going by default" makes the
 * keep-going answer the main (primary) one; otherwise Approve is. ⌘↵
 * approves and ⌘⇧↵ keeps going wherever the review is open (the composer
 * slot owns the keys and says so with `planApprovalKeysHint`).
 */
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverDescription, PopoverTrigger } from '@/components/ui/popover'
import type { OS } from '@/hooks/use-platform'
import { formatChord } from '@/lib/keyboard/chord'
import { cn } from '@/lib/utils'
import { KeepGoingTurns } from './KeepGoingControl'
import type { PlanDecision } from './usePlanDecision'

/** "⌘↵ approves · ⌘⇧↵ keeps going", under the composer card's answers. */
export function planApprovalKeysHint(os: OS, canKeepGoing: boolean): string {
  const yes = `${formatChord({ key: 'Enter', mod: true }, os)} approves`
  return canKeepGoing ? `${yes} · ${formatChord({ key: 'Enter', mod: true, shift: true }, os)} keeps going` : yes
}

/**
 * Where the answers are drawn:
 * - ``card``: the composer's card on a desktop window;
 * - ``card-phone``: the composer's card on a phone, which changes the turns
 *   on the Plan tab;
 * - ``footer``: the Plan tab's footer, inside an ``@container``;
 * - ``deck``: a phone's Plan tab, whose turns have a row of their own.
 */
export type PlanAnswersLayout = 'card' | 'card-phone' | 'footer' | 'deck'

/**
 * Per layout: the keep-going button's words (its name always keeps the whole
 * answer) and whether its ⌄ changes the turns. ``fit`` reads "Keep going (N
 * turns)" below 28rem of its container, so the footer's answers keep to one
 * row in a narrow canvas; ``short`` reads "Keep going".
 */
const LAYOUTS: Record<PlanAnswersLayout, { label: 'whole' | 'fit' | 'short'; turnsMenu: boolean }> = {
  card: { label: 'whole', turnsMenu: true },
  'card-phone': { label: 'whole', turnsMenu: false },
  footer: { label: 'fit', turnsMenu: true },
  deck: { label: 'short', turnsMenu: false },
}

export function PlanApproveButtons({
  decision,
  blocked,
  onApprove,
  layout,
  buttonClassName,
}: {
  decision: PlanDecision
  /** Something must be done first (comments to send, edits to save). */
  blocked: boolean
  /** Before answering (a phone drops its keyboard). */
  onApprove?: () => void
  layout: PlanAnswersLayout
  buttonClassName?: string
}) {
  const { label, turnsMenu } = LAYOUTS[layout]
  const keepGoingMain = decision.canKeepGoing && decision.keepGoing
  const keepGoingVariant = keepGoingMain ? 'primary' : 'secondary'
  const answer = (andKeepGoing: boolean) => {
    if (blocked || decision.submitting) return
    onApprove?.()
    decision.approveAs(andKeepGoing)
  }
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant={keepGoingMain ? 'secondary' : 'primary'}
        className={cn('shrink-0', buttonClassName)}
        disabled={blocked || decision.submitting}
        onClick={() => answer(false)}
      >
        Approve
      </Button>
      {decision.canKeepGoing && (
        <span data-keep-going="" className="inline-flex shrink-0 items-stretch gap-px">
          <Button
            type="button"
            size="sm"
            variant={keepGoingVariant}
            className={cn('shrink-0', turnsMenu && 'rounded-r-none', buttonClassName)}
            aria-label={decision.keepGoingLabel}
            aria-description={decision.keepGoingHint}
            disabled={blocked || decision.submitting || decision.keepGoingTurnsProblem !== null}
            onClick={() => answer(true)}
          >
            {label === 'short' ? 'Keep going' : label === 'fit' ? (
              <>
                <span className="@md:hidden">{decision.keepGoingLabel.replace(/^Approve and keep going/, 'Keep going')}</span>
                <span className="hidden @md:inline">{decision.keepGoingLabel}</span>
              </>
            ) : decision.keepGoingLabel}
          </Button>
          {turnsMenu && (
            <Popover>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    size="sm"
                    variant={keepGoingVariant}
                    className={cn('shrink-0 rounded-l-none px-1.5', buttonClassName)}
                    aria-label="Change turns"
                    aria-haspopup="dialog"
                    disabled={decision.submitting}
                  >
                    <ChevronDown aria-hidden="true" />
                  </Button>
                }
              />
              <PopoverContent side="top" align="end" role="dialog" aria-label="Keep going" className="w-64">
                <KeepGoingTurns decision={decision} />
                <PopoverDescription className="text-meta text-(--color-text-muted)">{decision.keepGoingTurnsProblem ?? decision.keepGoingHint}</PopoverDescription>
              </PopoverContent>
            </Popover>
          )}
        </span>
      )}
    </>
  )
}
