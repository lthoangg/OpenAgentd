/**
 * FailureLine — an error said in place: one sentence in the error tone,
 * announced, with the machine's words under Details (lib/inline-failure).
 * For a form or a dialog; a failed load uses LoadError, a failed action
 * elsewhere a failure toast.
 */
import { ErrorDetails } from '@/components/ui/error-details'
import type { InlineFailure } from '@/lib/inline-failure'
import { cn } from '@/lib/utils'

export function FailureLine({ failure, of, id, className }: {
  failure: InlineFailure | null
  /** What failed, for the Details toggle's name: "the move". */
  of: string
  /** For a field's aria-describedby. */
  id?: string
  className?: string
}) {
  if (!failure) return null
  return (
    <div className={cn('flex flex-col items-start', className)}>
      <p id={id} role="alert" className="text-xs text-(--color-error)">{failure.sentence}</p>
      <ErrorDetails of={of} error={failure.raw} />
    </div>
  )
}
