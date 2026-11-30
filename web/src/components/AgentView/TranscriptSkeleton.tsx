import { Skeleton } from '@/components/ui/skeleton'

const ANSWER_LINE_WIDTHS = [['w-full', 'w-11/12', 'w-3/5'], ['w-full', 'w-4/5']]

/** The bars alone, for a screen that names its own status (the phone's launch screen). */
export function TranscriptOutline({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={className ? `space-y-6 ${className}` : 'space-y-6'}>
      {ANSWER_LINE_WIDTHS.map((lines, turn) => (
        <div key={turn} className="space-y-3">
          <div className="flex justify-end">
            <Skeleton className={turn === 0 ? 'h-10 w-2/5' : 'h-10 w-1/3'} />
          </div>
          <div className="space-y-2">
            {lines.map((width) => <Skeleton key={width} className={`h-3 ${width}`} />)}
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * Stand-in for a saved session's transcript while its history loads: a
 * prompt bubble and answer lines per turn, so the real turns land where the
 * placeholder was. It fades in only after a beat (`oa-fade-in-late`), so a
 * fast load goes straight from blank to the transcript without a flash.
 */
export function TranscriptSkeleton({ label = 'Loading conversation' }: { label?: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" className="oa-fade-in-late">
      <TranscriptOutline />
    </div>
  )
}
