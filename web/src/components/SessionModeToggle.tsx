import type { SessionInteractionMode } from '@/api/types'
import { selectionHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'

// The words the user sees (design/redesign.md → Stage icons and words); the
// wire keeps ``code``.
const LABEL: Record<SessionInteractionMode, string> = { code: 'Build', plan: 'Plan' }
const OTHER: Record<SessionInteractionMode, SessionInteractionMode> = { code: 'plan', plan: 'code' }

/**
 * Build / Plan: one chip that names the mode in force; a tap switches to
 * the other (Tab does too, from the message field). One word on the run
 * deck rather than two segments, and no icon. Build, the default, sits on
 * the keycap wash; Plan takes the amber warn pair, so you always know you
 * are planning. Both words hold the slot (the other one unseen), so a
 * switch moves nothing beside it. Sized as the deck's other controls
 * (InputComposer → Send).
 */
export function SessionModeToggle({
  mode,
  pending = false,
  onChange,
  disabled = false,
}: {
  mode: SessionInteractionMode
  /**
   * True when `mode` is a switch queued behind an active turn. The backend
   * applies it when the turn closes rather than stopping the turn, so the
   * selection is shown as chosen but not yet in force.
   */
  pending?: boolean
  onChange: (mode: SessionInteractionMode) => void
  disabled?: boolean
}) {
  const other = OTHER[mode]
  const name = `${LABEL[mode]}${pending ? ' (applies after the current turn)' : ''}. Switch to ${LABEL[other]}`
  return (
    <button
      type="button"
      aria-label={name}
      title={pending ? 'Applies when the current turn finishes' : undefined}
      // aria-disabled, not disabled: a press on a native disabled button
      // reaches no handler, so focus (and the phone keyboard) would leave
      // the composer.
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (disabled) return
        selectionHapticFeedback()
        onChange(other)
      }}
      className={cn(
        'relative touch-hit inline-grid shrink-0 place-items-center rounded-full px-3 text-xs whitespace-nowrap select-none',
        'h-8 md:h-7 pointer-coarse:h-9 phone:text-subhead',
        'transition-colors duration-(--motion-instant)',
        mode === 'plan'
          ? 'bg-(--accent-orange-soft) text-(--accent-orange-text)'
          : 'bg-(--bg-key) text-(--color-text-2) hover:text-(--color-text)',
        disabled ? 'cursor-not-allowed opacity-50' : 'pointer-coarse:active:scale-95 motion-reduce:active:scale-100',
      )}
    >
      {pending && <span data-pending-dot="" aria-hidden="true" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-current" />}
      {(['code', 'plan'] as const).map((word) => (
        <span
          key={word}
          data-mode-word=""
          aria-hidden="true"
          className={cn('col-start-1 row-start-1', word !== mode && 'invisible')}
        >
          {LABEL[word]}
        </span>
      ))}
    </button>
  )
}
