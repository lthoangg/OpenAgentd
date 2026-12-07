/**
 * The phone's Chats screen around the chat list (``Sidebar`` with ``page``),
 * redesign 6.1, gallery page 5: a 44px top bar (‹ Computers, Settings and ✎
 * New chat top right), a large title naming the computer and a search field
 * that scroll with the list, and the list's end: Automations and Usage. No
 * bottom toolbar. The list itself (Needs you, Pinned, the workspaces) is the
 * sidebar's own. It is the middle level of the phone's stack: Computers ›
 * Chats › Chat › Canvas.
 */
import { useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronRight, Search, Settings, SquarePen } from 'lucide-react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { StatusDot, reachabilityLabel, type Reachability } from '@/components/ui/status-dot'
import { HealthDot } from '@/components/HealthDot'
import { PhoneBarButton, PhoneLargeTitle, PhoneNavBar } from '@/components/phone/PhoneNavBar'
import { usePressSlide } from '@/hooks/use-press-slide'
import { apiBaseUrl } from '@/api/base-url'
import { computerMidSentence, connectionDisplayName, formatBackendConnectionLabel } from '@/lib/app-backend'
import { mediumHapticFeedback } from '@/lib/haptics'
import { useBackendStatusQuery, useHealthQuery } from '@/queries/useHealthQuery'
import { useObservabilitySummaryQuery } from '@/queries/useObservabilitySummaryQuery'
import { useScheduledTasksQuery } from '@/queries/useSchedulerQuery'
import type { ScheduledTaskResponse } from '@/api/types'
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
 * Computers screen to go back to), Settings and ✎ on the right, and a small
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
  /** Settings and ✎ New chat. */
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
      className="relative touch-hit -mt-0.5 mb-2 flex max-w-full items-center rounded-control px-4 text-left text-subhead text-(--color-text-muted) transition-transform duration-(--motion-instant) pointer-coarse:active:scale-[0.98] focus-visible:outline-none"
    >
      <StatusDot state={state} showLabel />
    </button>
  )
}

/**
 * The large title (the computer's name), whether it answers, and the search
 * field under them, at the top of the scroller. The field only looks like
 * one: a tap opens ``SessionSearch``, which has the real input. It is a
 * plain button, sized from the phone's control step like the real field
 * (``SearchBar filled``).
 */
export function SessionsPageHeader({
  titleRef,
  searchRef,
  onSearch,
  onOpenServers,
}: {
  titleRef: Ref<HTMLHeadingElement>
  searchRef: Ref<HTMLButtonElement>
  onSearch: () => void
  onOpenServers?: () => void
}) {
  const { name } = useComputerTitle()
  return (
    <div data-sessions-page-header="" className="pb-2">
      <PhoneLargeTitle titleRef={titleRef}>{name}</PhoneLargeTitle>
      {onOpenServers && <SessionsServerLine onOpenServers={onOpenServers} />}
      <div className="px-4">
      <button
        ref={searchRef}
        type="button"
        onClick={onSearch}
        className="flex h-(--phone-control) w-full items-center gap-1.5 rounded-control bg-(--bg-key) px-2.5 text-left text-xs text-(--color-text-muted) transition-colors hover:bg-(--color-fill-key-hover) focus-visible:outline-none"
      >
        <Search size={16} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 truncate">Search chats</span>
      </button>
      </div>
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
      className="flex min-h-(--phone-control) w-full items-center gap-3 px-3 py-2 text-left transition-colors active:bg-(--bg-key) focus-visible:outline-none focus-visible:ring-inset"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-(--color-text)">{label}</span>
        <span className="block truncate text-meta text-(--color-text-muted)">{line}</span>
      </span>
      <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-(--color-text-muted)" />
    </button>
  )
}

/** "Next: Nightly tests at 02:00", or what there is instead. */
function automationsLine(tasks: readonly ScheduledTaskResponse[] | undefined): string {
  if (!tasks) return 'Loading…'
  const next = tasks
    .filter((task) => task.enabled && task.next_fire_at)
    .sort((a, b) => Date.parse(a.next_fire_at!) - Date.parse(b.next_fire_at!))[0]
  if (next) {
    const at = new Date(next.next_fire_at!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    return `Next: ${next.name} at ${at}`
  }
  return tasks.length === 0 ? 'None yet; ask in any chat to set one up' : 'Nothing scheduled to run'
}

/**
 * The list's end (gallery page 5): Automations and Usage of this computer,
 * each with one line worth reading. They take the bottom toolbar's place;
 * the theme lives in Settings → General.
 */
export function SessionsPageEnd({ onOpenScheduler, onOpenUsage }: { onOpenScheduler: () => void; onOpenUsage: () => void }) {
  const { name } = useComputerTitle()
  const tasks = useScheduledTasksQuery().data
  const week = useObservabilitySummaryQuery(7, {}).data
  const usageLine = week ? `${formatSpend(week.totals.estimated_cost_usd ?? 0)} this week` : 'Spend, turns and speed'
  return (
    <section aria-label={`On ${computerMidSentence(name)}`} data-sessions-page-end="" className="mx-1.5 mt-4 mb-6">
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
 * ✎ New chat, top right. Holding it opens "New chat in…", an action sheet
 * of the workspaces (DESIGN.md → Menus are action sheets): tap one to start
 * there, or Cancel. A tap, a mouse and a keyboard work as a plain button.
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
    <div {...newSlide.handlers} data-sessions-new-area="" className="relative touch-none select-none [-webkit-touch-callout:none]">
      <PhoneBarButton
        onClick={onNewSession}
        label="New chat"
        aria-haspopup={canPickWorkspace ? 'dialog' : undefined}
        aria-expanded={canPickWorkspace ? pickerOpen : undefined}
        data-sessions-new=""
        data-slide-id="new"
        // A finger on ✎ dims it, as every bar button; the hold that opens the sheet lets it go.
        data-pressed={!pickerOpen && newSlide.active === 'new' ? '' : undefined}
      >
        <SquarePen aria-hidden="true" />
      </PhoneBarButton>
      <ActionSheet
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="New chat in…"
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

/** Settings, top right beside ✎. */
export function SessionsSettingsButton({ onOpenSettings }: { onOpenSettings: () => void }) {
  return (
    <PhoneBarButton onClick={onOpenSettings} label="Settings">
      <Settings aria-hidden="true" />
    </PhoneBarButton>
  )
}
