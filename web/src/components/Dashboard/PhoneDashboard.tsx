/**
 * The Dashboard on a phone: a screen pushed over Sessions (‹ Sessions, a
 * large title that hands over to the bar's as it scrolls away, the counts
 * line), then the narrow card list (`DashboardCards`) for touch. A tap on a
 * card does what it needs from you, else opens the chat (pushed over this
 * screen, so Back returns here); a long press offers Open, Changes and Stop.
 * No diagram and no peek. It reads what the desktop Dashboard reads
 * (`useDashboardData`), and its elapsed-time clock runs only while it is on
 * top (`active`). Loaded on first use, with the Dashboard's chunk.
 */
import { useMemo, useState } from 'react'
import { LayoutDashboard, X } from 'lucide-react'
import { PhoneLargeTitle, PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { useLargeTitleCollapse } from '@/components/Sidebar/useLargeTitleCollapse'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import { dispatchAppEvent, APP_EVENTS } from '@/lib/app-events'
import { useDashboardActions } from './actions'
import { DashboardCards } from './DashboardCards'
import { DashboardCounts } from './DashboardCounts'
import { applyFilter, filterLabel, type DashboardFilter } from './model'
import { useDashboardData } from './useDashboardData'

export function PhoneDashboard({ active, onBack }: { active: boolean; onBack: () => void }) {
  const { barRef, titleRef, onScroll } = useLargeTitleCollapse(false)
  const { model, loading, now } = useDashboardData({ pollTail: false, clock: active })
  const actions = useDashboardActions({ phone: true })
  const [filter, setFilter] = useState<DashboardFilter>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const shown = useMemo(() => applyFilter(model.repositories, filter), [model.repositories, filter])
  const only = filterLabel(model.repositories, filter)
  const empty = !loading && model.repositories.length === 0
  return (
    <div data-phone-dashboard="" className="flex h-full w-full min-w-0 flex-col bg-(--bg-page)">
      <PhoneNavBar ref={barRef} largeTitle title="Dashboard" back={{ label: 'Sessions', onBack }} />
      <div data-phone-dashboard-scroller="" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pb-safe" onScroll={onScroll}>
        <div className="pb-3">
          <PhoneLargeTitle titleRef={titleRef}>Dashboard</PhoneLargeTitle>
          {!loading && !empty && <DashboardCounts counts={model.counts} className="px-4 pt-1" />}
          {only && (
            <div className="px-4 pt-2">
              <Button size="sm" variant="secondary" className="max-w-full" onClick={() => setFilter(null)} aria-label={`Show everything (now only ${only})`}>
                <span className="truncate">Only {only}</span>
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
        <div className="px-3 pb-10">
          {loading ? (
            <div className="flex flex-col gap-2" aria-label="Loading the Dashboard">
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 w-full rounded-xl" />)}
            </div>
          ) : empty ? (
            <EmptyState
              icon={LayoutDashboard}
              title="Nothing running"
              body="Sessions show here while they work, wait on a command or need you."
              action={<Button size="sm" variant="primary" onClick={() => dispatchAppEvent(APP_EVENTS.newSession)}>New session</Button>}
            />
          ) : (
            <DashboardCards
              repositories={shown}
              now={now}
              peekId={null}
              onPeek={() => {}}
              filter={filter?.kind === 'node' ? filter.key : null}
              onFilter={(key) => setFilter(key ? { kind: 'node', key } : null)}
              onFilterRepository={(path) => setFilter({ kind: 'repository', path })}
              actions={actions}
              canvasSessionId={null}
              selected={selected && shown.some((r) => r.nodes.some((n) => n.key === selected)) ? selected : null}
              onSelect={setSelected}
              touch
            />
          )}
        </div>
      </div>
    </div>
  )
}
