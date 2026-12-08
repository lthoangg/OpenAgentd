/**
 * LiveMark — the one mark for "running right now" inside a chat: a still
 * 6px dot in the ink tone with a ring breathing out of it (``oa-live-ring``).
 * A phone's run bar and the waiting line use it, so the same thing looks the
 * same wherever it runs. A running tool row has no mark (a light sweeps over
 * its words), nor does a turn's Working row (the word says it); see
 * design/chat.md → Transcript rows.
 *
 * The sidebar keeps its spinner: a list of chats, not one running row.
 */
import { cn } from '@/lib/utils'

export function LiveMark({ label, className }: {
  /** Its name for assistive tech; without one the mark is decoration beside words that say it. */
  label?: string
  className?: string
}) {
  return (
    <span
      data-live-mark=""
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('relative inline-flex size-1.5 shrink-0', className)}
    >
      <span className="oa-live-ring absolute inset-0 rounded-full bg-(--color-text-2)" />
      <span className="relative size-1.5 rounded-full bg-(--color-text-2)" />
    </span>
  )
}
