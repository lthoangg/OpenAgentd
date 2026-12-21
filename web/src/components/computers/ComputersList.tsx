import { useId, type ReactNode } from 'react'
import { PanelSection } from '@/components/ui/panel-section'
import { SectionCard } from '@/components/ui/section-card'
import { Skeleton } from '@/components/ui/skeleton'
import { ROW_PAD, TEXT } from '@/components/ui/panel-tokens'
import { cn } from '@/lib/utils'

/** The one line under the Computers title in the dialog, whose rows have a Use button. */
export const COMPUTERS_LINE = 'Where your agents run. Use switches this app to another one.'
/** The same line where a tap on a row uses it (the phone's screen): there is no Use button. */
export const COMPUTERS_LINE_TOUCH = 'Where your agents run. Tap one to use it.'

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
      description={touch ? COMPUTERS_LINE_TOUCH : COMPUTERS_LINE}
      flush
    >
      {children}
    </PanelSection>
  )
}

/**
 * One group of the list of computers: "Connected to" (the computer in use,
 * its card outlined), "Local servers" or "Account devices". A small muted
 * label above the card, an optional quieter note under it ("Signed in"), so
 * a narrow phone never crowds the two onto one line; a named group for
 * assistive tech, not a landmark.
 */
export function ComputerGroup({ title, note, current = false, id, children }: {
  title: string
  note?: ReactNode
  /** The computer in use: the card takes the accent edge. */
  current?: boolean
  /** `data-computer-group`, for tests and the drive. */
  id: string
  children: ReactNode
}) {
  const labelId = useId()
  return (
    <div role="group" aria-labelledby={labelId} data-computer-group={id} className="space-y-1.5">
      <div className="min-w-0 px-0.5 select-none">
        <h3 id={labelId} className={TEXT.hint}>{title}</h3>
        {note ? <p data-computer-group-note="" className={TEXT.subtle}>{note}</p> : null}
      </div>
      <SectionCard className={cn(current && 'border-(--color-accent)')}>
        <div className="divide-y divide-(--color-border-subtle)">{children}</div>
      </SectionCard>
    </div>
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
            <Skeleton className="size-8 shrink-0 rounded-control" />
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
