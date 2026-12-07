/**
 * The two answers to a plan, the same in the composer card and on the Plan
 * tab (decision 5 of the UI sweep): Approve, and — when the plan has a Done
 * when to check against — Approve and keep going, which starts a goal with
 * the real turn count in its name. Settings → Chats' "keep going by
 * default" makes the keep-going answer the main (primary) one; otherwise
 * Approve is. ⌘↵ approves and ⌘⇧↵ keeps going wherever the review is open
 * (the composer card owns the keys and says so with `planApprovalKeysHint`;
 * the Plan tab's footer says how to comment instead).
 */
import { Button } from '@/components/ui/button'
import type { OS } from '@/hooks/use-platform'
import { formatChord } from '@/lib/keyboard/chord'
import { cn } from '@/lib/utils'
import type { PlanDecision } from './usePlanDecision'

/** "⌘↵ approves · ⌘⇧↵ keeps going", under the composer card's answers. */
export function planApprovalKeysHint(os: OS, canKeepGoing: boolean): string {
  const yes = `${formatChord({ key: 'Enter', mod: true }, os)} approves`
  return canKeepGoing ? `${yes} · ${formatChord({ key: 'Enter', mod: true, shift: true }, os)} keeps going` : yes
}

export function PlanApproveButtons({
  decision,
  blocked,
  onApprove,
  compact = false,
  buttonClassName,
}: {
  decision: PlanDecision
  /** Something must be done first (comments to send, edits to save). */
  blocked: boolean
  /** Before answering (a phone drops its keyboard). */
  onApprove?: () => void
  /** A phone deck: "Keep going" on the button; its name keeps the whole answer. */
  compact?: boolean
  buttonClassName?: string
}) {
  const keepGoingMain = decision.canKeepGoing && decision.keepGoing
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
        <Button
          type="button"
          size="sm"
          variant={keepGoingMain ? 'primary' : 'secondary'}
          className={cn('shrink-0', buttonClassName)}
          aria-label={decision.keepGoingLabel}
          title={decision.keepGoingHint}
          disabled={blocked || decision.submitting || decision.keepGoingTurnsProblem !== null}
          onClick={() => answer(true)}
        >
          {compact ? 'Keep going' : decision.keepGoingLabel}
        </Button>
      )}
    </>
  )
}
