/**
 * The turns a plan's goal gets when it is approved with Approve and keep
 * going: "Keep going for [50] turns", on the Plan tab beside its two
 * answers (the composer card names the count on its button). The count is
 * the review's, so a change here is what the composer's ⌘⇧↵ sends too.
 */
import { cn } from '@/lib/utils'
import { MAX_GOAL_TURNS, type PlanDecision } from './usePlanDecision'

export function KeepGoingTurns({
  decision,
  onTurnsFocusChange,
  className,
}: {
  decision: PlanDecision
  /** The Plan tab keeps this row mounted while the turns field holds the phone keyboard. */
  onTurnsFocusChange?: (focused: boolean) => void
  className?: string
}) {
  const { keepGoingTurnsProblem, turnsText } = decision
  return (
    <label className={cn('flex min-w-0 items-center gap-1 text-meta text-(--color-text-muted)', className)} title={decision.keepGoingHint}>
      Keep going for
      <input
        type="number"
        inputMode="numeric"
        min={1}
        max={MAX_GOAL_TURNS}
        aria-label="Turns for this goal"
        aria-invalid={keepGoingTurnsProblem ? true : undefined}
        value={turnsText}
        disabled={decision.submitting}
        onChange={(event) => decision.setTurnsText(event.target.value)}
        onFocus={() => onTurnsFocusChange?.(true)}
        onBlur={() => onTurnsFocusChange?.(false)}
        className="h-6 w-14 rounded-md border border-(--color-border) bg-(--bg-page) px-1.5 text-right font-mono text-meta text-(--color-text) outline-none focus:border-(--color-text-subtle) aria-invalid:border-(--color-error) pointer-coarse:h-9"
      />
      turns
    </label>
  )
}
