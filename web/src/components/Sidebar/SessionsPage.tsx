/**
 * The phone's Chats screen around the chat list (``Sidebar`` with ``page``),
 * redesign 6.1 and the phone ergonomics pass (mockups/mobile.html, 1 option
 * 2): a 44px top bar (‹ Computers; Search and Settings top right), a large
 * title naming the computer that scrolls with the list, a search field that
 * waits under the title until a pull asks for it (as iOS's Mail hides it),
 * the Dashboard's row, the list's end (Automations and Usage), and a round New chat floating at
 * the bottom right, under the thumb. The list itself (Needs you, Pinned, the
 * workspaces) is the sidebar's own. It is the middle level of the phone's
 * stack: Computers › Chats › (Dashboard ›) Chat › Canvas.
 */
import { useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronRight, Search, Settings, SquarePen } from 'lucide-react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { StatusDot, reachabilityLabel, type Reachability } from '@/components/ui/status-dot'
import { HealthDot } from '@/components/HealthDot'
import { PhoneBarButton, PhoneLargeTitle, PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { useNavigate } from '@tanstack/react-router'
import { needsYouSessions, runningSessions } from '@/lib/active-sessions'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'
import { dashboardSummary } from './DashboardRow'
import { usePressSlide } from '@/hooks/use-press-slide'
import { apiBaseUrl } from '@/api/base-url'
import { computerMidSentence, connectionDisplayName, formatBackendConnectionLabel } from '@/lib/app-backend'
import { mediumHapticFeedback } from '@/lib/haptics'
import { useBackendStatusQuery, useHealthQuery } from '@/queries/useHealthQuery'
import { useObservabilitySummaryQuery } from '@/queries/useObservabilitySummaryQuery'
import { useScheduledTasksQuery } from '@/queries/useSchedulerQuery'
import type { ScheduledTaskResponse } from '@/api/types'
import { formatCompactUpcoming } from '@/utils/format'
import { formatSpend } from '@/utils/telemetryFormat'

/** The computer the list belongs to, as the Chats screen names it. */
function useComputerTitle(): { name: string; state: Reachability } {
  const health = useHealthQuery()
  const backendStatus = useBackendStatusQuery()
  const label = formatBackendConnectionLabel(backendStatus.data ?? null, apiBaseUrl())
  // In a browser there is no app shell to report a status, and the Computers
  // screen calls the page's own server "This server"; say the same here.
  const inBrowser = backendStatus.isSuccess && backendStatus.data === null
  const name = connectionDisplayName(label, inBrowser)
  const state: Reachability = health.isSuccess ? 'connected' : health.isError ? 'unreachable' : 'connecting'
  return { name, state }
}

/**
 * The top bar: ‹ Computers on the left (the server chip when there is no
 * Computers screen to go back to), Search and Settings on the right, and a small
 * centred title that shows once the large one has scrolled away (a
 * `PhoneNavBar` with `largeTitle`, as Computers has).
 */
export function SessionsPageBar({
  barRef,
  onOpenServers,
  actions,
}: {
  barRef: Ref<HTMLElement>
  onOpenServers?: () => void
  /** Search and Settings. */
  actions?: ReactNode
}) {
  const { name } = useComputerTitle()
  return (
    <PhoneNavBar
      ref={barRef}
      data-sessions-page-bar=""
      largeTitle
      title={name}
      back={onOpenServers ? { label: 'Computers', onBack: onOpenServers } : undefined}
      leading={onOpenServers ? undefined : <HealthDot />}
      trailing={<div className="flex items-center gap-1">{actions}</div>}
    />
  )
}

/**
 * Under the large title: whether the computer answers, as the status dot and
 * the shared word. A tap goes down to Computers.
 */
function SessionsServerLine({ onOpenServers }: { onOpenServers: () => void }) {
  const { name, state } = useComputerTitle()
  return (
    <button
      type="button"
      onClick={onOpenServers}
      data-sessions-server=""
      aria-label={`${name}, ${reachabilityLabel(state).replace(/…$/, '')}. Show computers`}
      className="relative touch-hit -mt-0.5 mb-2 flex max-w-full items-center rounded-control px-4 text-left text-subhead text-(--color-text-muted) transition-transform duration-(--motion-instant) pointer-coarse:active:scale-[0.98]"
    >
      <StatusDot state={state} showLabel />
    </button>
  )
}

/**
 * The large title (the computer's name), whether it answers, and the search
 * field under them once a pull has revealed it (``searchShown``), then the
 * Dashboard's row, at the top of the scroller. The field only looks like one: a tap opens
 * ``SessionSearch``, which has the real input. It is a plain button, sized
 * from the phone's control step like the real field (``SearchBar filled``).
 */
export function SessionsPageHeader({
  titleRef,
  searchShown,
  onSearch,
  onOpenServers,
}: {
  titleRef: Ref<HTMLHeadingElement>
  searchShown: boolean
  onSearch: () => void
  onOpenServers?: () => void
}) {
  const { name } = useComputerTitle()
  return (
    <div data-sessions-page-header="" className="pb-2">
      <PhoneLargeTitle titleRef={titleRef}>{name}</PhoneLargeTitle>
      {onOpenServers && <SessionsServerLine onOpenServers={onOpenServers} />}
      <Collapsible open={searchShown}>
        <div className="px-4">
          <button
            type="button"
            data-sessions-search-field=""
            // The bar's Search names it already; this is the same way in.
            aria-hidden="true"
            tabIndex={-1}
            onClick={onSearch}
            className="flex h-(--phone-control) w-full items-center gap-1.5 rounded-control bg-(--bg-key) px-2.5 text-left text-xs text-(--color-text-muted) transition-colors hover:bg-(--color-fill-key-hover)"
          >
            <Search size={16} aria-hidden="true" className="shrink-0" />
            <span className="min-w-0 truncate">Search sessions</span>
          </button>
        </div>
      </Collapsible>
      <SessionsDashboardRow />
    </div>
  )
}

/** The Dashboard, atop the list: what runs in a few words, and › to the screen it pushes. */
function SessionsDashboardRow() {
  const navigate = useNavigate()
  const active = useActiveSessionsQuery().data
  return (
    <div data-sessions-dashboard="" className="mx-1.5 overflow-hidden rounded-surface bg-(--bg-card)">
      <EndRow label="Dashboard" line={dashboardSummary(runningSessions(active).length, needsYouSessions(active).length)} onClick={() => { void navigate({ to: '/dashboard' }) }} />
    </div>
  )
}

/** One row at the list's end: a name, one line worth reading, ›. */
function EndRow({ label, line, onClick }: { label: string; line: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${label}. ${line}`}
      className="flex min-h-(--phone-control) w-full items-center gap-3 px-3 py-2 text-left transition-colors active:bg-(--bg-key) focus-visible:ring-inset"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-(--color-text)">{label}</span>
        <span className="block truncate text-meta text-(--color-text-muted)">{line}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
    </button>
  )
}

/** "Next: Nightly tests · 02:00" (the Automations list's own time), or what there is instead. */
export function automationsLine(tasks: readonly ScheduledTaskResponse[] | undefined, now: Date = new Date()): string {
  if (!tasks) return 'Loading…'
  const next = tasks
    .filter((task) => task.enabled && task.next_fire_at)
    .sort((a, b) => Date.parse(a.next_fire_at!) - Date.parse(b.next_fire_at!))[0]
  if (next) {
    return `Next: ${next.name} · ${formatCompactUpcoming(next.next_fire_at, now)}`
  }
  return tasks.length === 0 ? 'None yet; ask in any session to set one up' : 'Nothing scheduled to run'
}

/**
 * The list's end (gallery page 5): Automations and Usage of this computer,
 * each with one line worth reading. They take the bottom toolbar's place;
 * the theme lives in Settings → Appearance.
 */
export function SessionsPageEnd({ onOpenScheduler, onOpenUsage }: { onOpenScheduler: () => void; onOpenUsage: () => void }) {
  const { name } = useComputerTitle()
  const tasks = useScheduledTasksQuery().data
  const week = useObservabilitySummaryQuery(7, {}).data
  const usageLine = week ? `${formatSpend(week.totals.estimated_cost_usd ?? 0)} this week` : 'Spend, turns and speed'
  return (
    // ``mb-20``: room under the last row for the floating New chat (52px and its margin).
    <section aria-label={`On ${computerMidSentence(name)}`} data-sessions-page-end="" className="mx-1.5 mt-4 mb-20">
      {/* The label lines up with the list's headings above it (Workspaces). */}
      <h2 className="truncate pl-1.5 pb-1 text-xs font-semibold text-(--color-text-muted)">On {computerMidSentence(name)}</h2>
      <div className="divide-y divide-(--color-border-subtle) overflow-hidden rounded-surface bg-(--bg-card)">
        <EndRow label="Automations" line={automationsLine(tasks?.tasks)} onClick={onOpenScheduler} />
        <EndRow label="Usage" line={usageLine} onClick={onOpenUsage} />
      </div>
    </section>
  )
}

/** A row of ✎'s hold sheet: a workspace to start a new chat in. */
export interface NewSessionChoice {
  path: string
  label: string
  /** The workspace a tap on ✎ starts in. */
  current?: boolean
}

/**
 * New chat: a round 52px button floating over the list's bottom right, under
 * the thumb, out of the scroller so it stays put while the list moves.
 * Holding it opens "New chat in…", an action sheet of the workspaces
 * (DESIGN.md → Menus are action sheets): tap one to start there, or Cancel.
 * A tap, a mouse and a keyboard work as a plain button.
 * The Sidebar hides it while searching, so it never rides up on the soft
 * keyboard.
 */
export function SessionsNewChatButton({
  onNewSession,
  onNewSessionIn,
  newSessionChoices = [],
}: {
  onNewSession: () => void
  /** Start a new chat in a workspace picked from ✎'s hold menu. */
  onNewSessionIn?: (path: string) => void
  newSessionChoices?: readonly NewSessionChoice[]
}) {
  // A ref mirrors the state for the gesture's callbacks, which run before
  // React has re-rendered with the sheet open.
  const [pickerOpen, setPickerOpenState] = useState(false)
  const pickerOpenRef = useRef(false)
  const setPickerOpen = (open: boolean) => {
    pickerOpenRef.current = open
    setPickerOpenState(open)
  }
  const canPickWorkspace = Boolean(onNewSessionIn) && newSessionChoices.length > 0
  const newSlide = usePressSlide({
    canHold: (id) => id === 'new' && canPickWorkspace && !pickerOpenRef.current,
    onHold: () => {
      mediumHapticFeedback()
      setPickerOpen(true)
    },
    // The release that ends the hold leaves the sheet up for a tap.
    onRelease: (id) => {
      if (!pickerOpenRef.current && id === 'new') onNewSession()
    },
  })
  return (
    <div data-sessions-new-float="" className="pointer-events-none absolute right-4 bottom-0 z-10 pb-safe">
    <div {...newSlide.handlers} data-sessions-new-area="" className="pointer-events-auto relative mb-2 touch-none select-none [-webkit-touch-callout:none]">
      <Button
        type="button"
        variant="primary"
        size="icon"
        onClick={onNewSession}
        aria-label="New session"
        aria-haspopup={canPickWorkspace ? 'dialog' : undefined}
        aria-expanded={canPickWorkspace ? pickerOpen : undefined}
        data-sessions-new=""
        data-slide-id="new"
        // A finger on it presses it in; the hold that opens the sheet lets it go.
        data-pressed={!pickerOpen && newSlide.active === 'new' ? '' : undefined}
        // Round and 52px: ``!`` beats the icon size's square.
        className="size-13! min-h-13! min-w-13! rounded-full! shadow-(--shadow-depth) transition-[scale,background-color,color] duration-(--motion-fast) ease-(--ease-out) data-pressed:scale-[0.92]"
      >
        <SquarePen className="size-5" aria-hidden="true" />
      </Button>
    </div>
      <ActionSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="New session in…"
        cancel
        items={newSessionChoices.map((choice) => ({
          id: choice.path,
          label: choice.label,
          detail: choice.current ? 'current' : undefined,
          run: () => onNewSessionIn?.(choice.path),
        }))}
      />
    </div>
  )
}

/** Search, top right before Settings: opens the search in place, and takes focus back when it closes. */
export function SessionsSearchButton({ onSearch, searchRef }: { onSearch: () => void; searchRef: Ref<HTMLButtonElement> }) {
  return (
    <PhoneBarButton ref={searchRef} onClick={onSearch} label="Search sessions">
      <Search aria-hidden="true" />
    </PhoneBarButton>
  )
}

/** Settings, top right. */
export function SessionsSettingsButton({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <PhoneBarButton onClick={onOpenSettings} label="Settings">
      <Settings aria-hidden="true" />
    </PhoneBarButton>
  )
}
