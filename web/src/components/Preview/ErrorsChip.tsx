/** How many errors a page logged, as a button that opens the console. */
import { chipClass } from '@/components/ui/chip'
import { cn } from '@/lib/utils'

export function ErrorsChip({ count, onOpen, className }: { count: number; onOpen: () => void; className?: string }) {
  const noun = count === 1 ? 'error' : 'errors'
  return (
    <button
      type="button"
      data-console-errors=""
      aria-label={`Open the console: ${count} ${noun}`}
      onClick={onOpen}
      className={cn(chipClass({ tone: 'error' }), 'touch-hit relative cursor-pointer', className)}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {count > 99 ? '99+' : count} {noun}
    </button>
  )
}
