/**
 * The Dashboard's row atop the desktop sidebar and a tablet's drawer, with
 * what runs in a few words ("4 working, 2 need you"), in the Dashboard's own
 * counts. What only waits is said when nothing works, and always to a screen
 * reader. Selected while the Dashboard is shown. A phone's Sessions screen has its own (SessionsPage).
 */
import { LayoutDashboard } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { listRowClass } from '@/components/ui/list-row'
import { activityCounts } from '@/lib/active-sessions'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'

/** `all`: name what waits even while something works. */
export function dashboardSummary({ working, needs_input: needsYou, waiting }: ReturnType<typeof activityCounts>, all = false): string {
  return [
    working > 0 && `${working} working`,
    waiting > 0 && (all || working === 0) && `${waiting} waiting`,
    needsYou > 0 && `${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you`,
  ].filter(Boolean).join(', ')
}

export function DashboardRow({ current = false, onNavigate }: { current?: boolean; onNavigate?: () => void }) {
  const navigate = useNavigate()
  const active = useActiveSessionsQuery().data
  const counts = activityCounts(active)
  const summary = dashboardSummary(counts)
  return (
    <div className="shrink-0 px-2 pb-1 pt-1">
      <button
        type="button"
        data-sidebar-dashboard=""
        aria-current={current ? 'page' : undefined}
        aria-label={summary ? `Dashboard, ${dashboardSummary(counts, true)}` : 'Dashboard'}
        onClick={() => { void navigate({ to: '/dashboard' }); onNavigate?.() }}
        className={listRowClass({ current })}
      >
        <LayoutDashboard aria-hidden="true" className="-mx-0.5 size-4 shrink-0 text-(--color-text-muted)" />
        <span className="min-w-0 flex-1 truncate">Dashboard</span>
        <span className="min-w-0 truncate text-meta text-(--color-text-muted)">{summary}</span>
      </button>
    </div>
  )
}
