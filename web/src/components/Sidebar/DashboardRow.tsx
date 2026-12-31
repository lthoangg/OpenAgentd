/**
 * The Dashboard's row atop the desktop sidebar and a tablet's drawer, with
 * what runs in a few words ("4 working · 2 need you"); selected while the
 * Dashboard is shown. A phone's Sessions screen has its own (SessionsPage).
 */
import { LayoutDashboard } from 'lucide-react'
import { useNavigate } from '@tanstack/react-router'
import { listRowClass } from '@/components/ui/list-row'
import { needsYouSessions, runningSessions } from '@/lib/active-sessions'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'

export function dashboardSummary(working: number, needsYou: number): string {
  const parts = [working > 0 && `${working} working`, needsYou > 0 && `${needsYou} ${needsYou === 1 ? 'needs' : 'need'} you`].filter(Boolean)
  return parts.length ? parts.join(' · ') : 'Nothing running'
}

export function DashboardRow({ current = false, onNavigate }: { current?: boolean; onNavigate?: () => void }) {
  const navigate = useNavigate()
  const active = useActiveSessionsQuery().data
  // Nothing until the sessions are read: "Nothing running" would be a guess.
  const summary = active && dashboardSummary(runningSessions(active).length, needsYouSessions(active).length)
  return (
    <div className="shrink-0 px-1.5 pb-1 pt-1">
      <button
        type="button"
        data-sidebar-dashboard=""
        aria-current={current ? 'page' : undefined}
        aria-label={summary ? `Dashboard, ${summary}` : 'Dashboard'}
        onClick={() => { void navigate({ to: '/dashboard' }); onNavigate?.() }}
        className={listRowClass({ current })}
      >
        <LayoutDashboard aria-hidden="true" className="size-3.5 shrink-0 text-(--color-text-muted)" />
        <span className="min-w-0 flex-1 truncate">Dashboard</span>
        <span className="min-w-0 truncate text-meta text-(--color-text-muted)">{summary}</span>
      </button>
    </div>
  )
}
