/** How many errors a page logged, as a button that lists them (``PageErrors``). */
import { chipClass } from '@/components/ui/chip'
import { cn } from '@/lib/utils'

export function ErrorsChip({ count, onOpen }: { count: number; onOpen: () => void }) {
  const noun = count === 1 ? 'error' : 'errors'
  return (
    <button
      type="button"
      data-page-errors=""
      aria-label={`Show ${count} ${noun}`}
      onClick={onOpen}
      className={cn(chipClass({ tone: 'error' }), 'touch-hit relative cursor-pointer')}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {count > 99 ? '99+' : count} {noun}
    </button>
  )
}
