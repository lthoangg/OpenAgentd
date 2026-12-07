/**
 * LoadError — the one failed load (DESIGN.md → Rulebook 10): "Couldn't load
 * X." and a Retry beside it, on the error wash. A whole pane, a section or a
 * row that could not load all say it this way; Retry is busy while it runs.
 */
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function LoadError({ message, onRetry, retrying = false, className }: {
  message: string
  onRetry?: () => void
  retrying?: boolean
  /** Placement (margins); the strip draws its own padding. */
  className?: string
}) {
  return (
    <div
      data-load-error=""
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-(--color-error-subtle) py-1.5 pr-1.5 pl-3 text-xs text-(--color-error)', className)}
    >
      {/* Only the words are announced, not the Retry beside them. */}
      <p role="alert" className="min-w-0 flex-1">{message}</p>
      {onRetry && (
        <Button size="sm" variant="secondary" className="bg-(--bg-card)" pending={retrying} onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  )
}
