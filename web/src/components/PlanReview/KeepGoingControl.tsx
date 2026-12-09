/**
 * The turns a plan's goal gets when it is approved with Approve and keep
 * going: "Keep going for [50] turns", in the keep-going button's ⌄ popover
 * (on a phone, in the sheet Approve's ⌄ opens). The
 * count is the review's, so a change here is what ⌘⇧↵ sends too.
 */
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { MAX_GOAL_TURNS, type PlanDecision } from './usePlanDecision'

export function KeepGoingTurns({
  decision,
  className,
}: {
  decision: PlanDecision
  className?: string
}) {
  const { keepGoingTurnsProblem, turnsText } = decision
  return (
    <label className={cn('flex min-w-0 items-center gap-1 text-meta text-(--color-text-muted)', className)}>
      Keep going for
      <Input
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_GOAL_TURNS}
        aria-label="Turns for this goal"
        aria-invalid={keepGoingTurnsProblem ? true : undefined}
        value={turnsText}
        disabled={decision.submitting}
        onChange={(event) => decision.setTurnsText(event.target.value)}
        compact
        fullWidth={false}
        className="w-14 text-right font-mono"
      />
      turns
    </label>
  )
}
