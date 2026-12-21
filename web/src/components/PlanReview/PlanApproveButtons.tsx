/**
 * The two answers to a plan, drawn in the Plan tab's footer off a phone (a
 * phone has ``PlanPhoneAnswers``; see ``plan-surface``): Approve, and — when the plan has a Done
 * when to check against — Approve and keep going, which starts a goal with
 * the real turn count in its name. The count is changed from the button's
 * own ⌄ (a small popover with the turns and what keeping going means), so
 * it shows once. Settings → Sessions' "Keep going after approval" makes the
 * keep-going answer the only one (``onlyKeepGoing``); otherwise Approve is
 * the main one. ⌘↵ gives the main answer and ⌘⇧↵ keeps going while the tab is on screen
 * (``PlanAnswerKeys``; the footer says so with `planApprovalKeysHint`).
 */
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverDescription, PopoverTrigger } from '@/components/ui/popover'
import { getPlatform, type OS } from '@/hooks/use-platform'
import { ariaChord, formatChord } from '@/lib/keyboard/chord'
import { cn } from '@/lib/utils'
import { KeepGoingTurns } from './KeepGoingControl'
import type { PlanDecision } from './usePlanDecision'

/** "⌘↵ approves · ⌘⇧↵ keeps going", in the Plan tab's footer hint. */
export function planApprovalKeysHint(os: OS, decision: Pick<PlanDecision, 'canKeepGoing' | 'onlyKeepGoing'>): string {
  const enter = formatChord({ key: 'Enter', mod: true }, os)
  if (decision.onlyKeepGoing) return `${enter} approves and keeps going`
  const yes = `${enter} approves`
  return decision.canKeepGoing ? `${yes} · ${formatChord({ key: 'Enter', mod: true, shift: true }, os)} keeps going` : yes
}

export function PlanApproveButtons({
  decision,
  blocked,
  buttonClassName,
}: {
  decision: PlanDecision
  /** Something must be done first (comments to send, edits to save). */
  blocked: boolean
  buttonClassName?: string
}) {
  const keepGoingVariant = decision.onlyKeepGoing ? 'primary' : 'secondary'
  // The keys PlanAnswerKeys binds, named so each button's hint shows its own.
  const { os } = getPlatform()
  const approveKeys = ariaChord({ key: 'Enter', mod: true }, os)
  const keepGoingKeys = decision.onlyKeepGoing ? approveKeys : ariaChord({ key: 'Enter', mod: true, shift: true }, os)
  const answer = (andKeepGoing: boolean) => {
    if (blocked || decision.submitting) return
    decision.approveAs(andKeepGoing)
  }
  return (
    <>
      {!decision.onlyKeepGoing && (
        <Button
          type="button"
          size="sm"
          variant="primary"
          className={cn('shrink-0', buttonClassName)}
          disabled={blocked || decision.submitting}
          aria-keyshortcuts={approveKeys}
          onClick={() => answer(false)}
        >
          Approve
        </Button>
      )}
      {decision.canKeepGoing && (
        <span data-keep-going="" className="inline-flex shrink-0 items-stretch gap-px">
          <Button
            type="button"
            size="sm"
            variant={keepGoingVariant}
            className={cn('shrink-0 rounded-r-none', buttonClassName)}
            aria-label={decision.keepGoingLabel}
            aria-description={decision.keepGoingHint}
            aria-keyshortcuts={keepGoingKeys}
            disabled={blocked || decision.submitting || decision.keepGoingTurnsProblem !== null}
            onClick={() => answer(true)}
          >
            {/* "Keep going (N turns)" below 28rem of the footer, so it keeps to one row in a narrow canvas. */}
            <span className="@md:hidden">{decision.keepGoingLabel.replace(/^Approve and keep going/, 'Keep going')}</span>
            <span className="hidden @md:inline">{decision.keepGoingLabel}</span>
          </Button>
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
            <PopoverContent sheet="Keep going" side="top" align="end" role="dialog" aria-label="Keep going" className="w-64">
              <KeepGoingTurns decision={decision} />
              <PopoverDescription className="text-meta text-(--color-text-muted)">{decision.keepGoingTurnsProblem ?? decision.keepGoingHint}</PopoverDescription>
            </PopoverContent>
          </Popover>
        </span>
      )}
    </>
  )
}
