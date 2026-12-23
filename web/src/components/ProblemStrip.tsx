/**
 * The one strip for what is wrong (``ConnectionBanner`` decides what it
 * says): what is off and what to do, on the soft twin of its status colour.
 * No icon; a spinner only while it fixes itself. On a phone the buttons drop
 * under a line they would cut short.
 */
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Problem } from '@/stores/useProblemStripStore'

const TONE: Record<Problem['severity'], string> = {
  error: 'bg-(--color-error-subtle) text-(--color-diff-del-text)',
  warn: 'bg-(--accent-orange-soft) text-(--accent-orange-text)',
  info: 'bg-(--bg-key) text-(--color-text-2)',
}

export function ProblemStrip({ strip }: { strip: Problem }) {
  return (
    <div
      role={strip.severity === 'info' ? 'status' : 'alert'}
      data-problem-strip={strip.severity}
      className={cn('mx-3 mt-2.5 flex min-h-9 shrink-0 items-center gap-2.5 max-sm:flex-wrap max-sm:justify-end max-sm:gap-y-1 rounded-(--radius-control) py-1 pr-1.5 pl-3 text-xs', TONE[strip.severity])}
    >
      {strip.busy && (
        <span aria-hidden="true" className="size-3 shrink-0 rounded-full border-[1.5px] border-current border-t-transparent motion-safe:animate-spin" />
      )}
      <p className="min-w-0 flex-1 truncate max-sm:flex-auto max-sm:py-1 max-sm:whitespace-normal">{strip.text}</p>
      {strip.actions && (
        <div className="flex shrink-0 items-center gap-2.5">
          {strip.actions.map((action) => (
            <Button key={action.label} type="button" size="xs" variant={action.quiet ? 'quiet' : 'secondary'} disabled={action.disabled} onClick={action.run}>
              {action.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
