import type { ReactNode } from 'react'
import { PanelSection } from '@/components/ui/panel-section'
import { SectionCard } from '@/components/ui/section-card'
import { Skeleton } from '@/components/ui/skeleton'
import { ROW_PAD } from '@/components/settings/tokens'
import { cn } from '@/lib/utils'

/** The list's card, under its "Computers" heading unless the host already shows one. */
export function ComputersList({ untitled, touch, children }: { untitled: boolean; touch: boolean; children: ReactNode }) {
  if (untitled) {
    return (
      <SectionCard>
        <div className="divide-y divide-(--color-border-subtle)">{children}</div>
      </SectionCard>
    )
  }
  return (
    <PanelSection
      title="Computers"
      description={touch ? 'Tap a computer to use it.' : 'Where your agents run. Use switches this app to another one.'}
      flush
    >
      {children}
    </PanelSection>
  )
}

/** Name widths, so the placeholder rows read as different computers. */
const SKELETON_COMPUTER_WIDTHS = [['w-1/3', 'w-1/2'], ['w-2/5', 'w-2/5'], ['w-1/4', 'w-1/3']]

/**
 * Computers on their way: rows with a row's height and padding (a status
 * dot, a name, a status line), so the list lands without moving.
 */
export function ServerRowsSkeleton({ rows = 2, label = 'Loading computers' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} data-server-rows-skeleton="" className="oa-fade-in-late divide-y divide-(--color-border-subtle)">
      {Array.from({ length: rows }, (_, index) => {
        const [name, line] = SKELETON_COMPUTER_WIDTHS[index % SKELETON_COMPUTER_WIDTHS.length]
        return (
          <div key={index} aria-hidden="true" className={cn('flex min-h-(--phone-control) items-center gap-3 md:min-h-14', ROW_PAD)}>
            <Skeleton className="size-2 shrink-0 rounded-full" />
            <span className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className={cn('h-3', name)} />
              <Skeleton className={cn('h-2.5', line)} />
            </span>
          </div>
        )
      })}
    </div>
  )
}
