import { Skeleton } from '@/components/ui/skeleton'

/**
 * Stands in for palette rows still on their way, where "Nothing here yet"
 * would be wrong: two rows of a row's size (Rulebook 10), named "Loading…"
 * for screen readers.
 */
export function PaletteLoadingRow() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading…"
      data-palette-loading=""
      className="oa-fade-in-late"
    >
      {['w-2/5', 'w-1/3'].map((width) => (
        <div key={width} aria-hidden="true" className="flex items-center gap-3 h-8 px-3 pointer-coarse:h-9 phone:h-(--phone-row)">
          <Skeleton className={`h-3 ${width}`} />
        </div>
      ))}
    </div>
  )
}
