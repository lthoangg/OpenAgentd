/** The Dashboard's legend: how many sessions work, need you, and wait. */
import { cn } from '@/lib/utils'
import type { DashboardModel } from './model'
import { StatusRing } from './StatusRing'

export function DashboardCounts({ counts, className }: { counts: DashboardModel['counts']; className?: string }) {
  return (
    <p data-dashboard-counts="" className={cn('flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-meta text-(--color-text-muted)', className)}>
      <span className="inline-flex items-center gap-1.5"><StatusRing state="working" size="sm" still={counts.working === 0} /><b className="font-semibold text-(--color-text)">{counts.working}</b> working</span>
      <span className="inline-flex items-center gap-1.5"><StatusRing state="needs_input" size="sm" /><b className="font-semibold text-(--color-text)">{counts.needs_input}</b> {counts.needs_input === 1 ? 'needs' : 'need'} you</span>
      <span className="inline-flex items-center gap-1.5"><StatusRing state="waiting" size="sm" /><b className="font-semibold text-(--color-text)">{counts.waiting}</b> waiting on a command or agents</span>
    </p>
  )
}
