/**
 * The phone's Chats screen around the chat list (``Sidebar`` with ``page``),
 * redesign 6.1, gallery page 5: a 44px top bar (‹ Computers, Settings and ✎
 * New chat top right), a large title naming the computer and a search field
 * that scroll with the list, and the list's end: Automations and Usage. No
 * bottom toolbar. The list itself (Needs you, Pinned, the projects) is the
 * sidebar's own. It is the middle level of the phone's stack: Computers ›
 * Chats › Chat › Canvas.
 */
import { useRef, useState, type ReactNode, type Ref } from 'react'
import { ChevronRight, Search, Settings, SquarePen } from 'lucide-react'
import { ActionSheet } from '@/components/ui/action-sheet'
import { Button } from '@/components/ui/button'
import { HealthDot } from '@/components/HealthDot'
import { PhoneBackButton } from '@/components/phone/PhoneNavBar'
import { usePressSlide } from '@/hooks/use-press-slide'
import { apiBaseUrl } from '@/api/base-url'
import { connectionDisplayName, formatBackendConnectionLabel } from '@/lib/app-backend'
import { mediumHapticFeedback } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { useBackendStatusQuery, useHealthQuery } from '@/queries/useHealthQuery'
import { useObservabilitySummaryQuery } from '@/queries/useObservabilitySummaryQuery'
import { useScheduledTasksQuery } from '@/queries/useSchedulerQuery'
import type { ScheduledTaskResponse } from '@/api/types'
import { formatSpend } from '@/utils/telemetryFormat'

/** The computer the list belongs to, as the Chats screen names it. */
function useComputerTitle(): { name: string; state: 'connected' | 'not reachable' | 'connecting…'; health: ReturnType<typeof useHealthQuery> } {
  const health = useHealthQuery()
  const backendStatus = useBackendStatusQuery()
  const label = formatBackendConnectionLabel(backendStatus.data ?? null, apiBaseUrl())
  // In a browser there is no app shell to report a status, and the Computers
  // screen calls the page's own server "This server"; say the same here.
  const inBrowser = backendStatus.isSuccess && backendStatus.data === null
  const name = connectionDisplayName(label, inBrowser)
  const state = health.isSuccess ? 'connected' : health.isError ? 'not reachable' : 'connecting…'
  return { name, state, health }
}

/**
 * The top bar: ‹ Computers on the left (the server chip when there is no
 * Computers screen to go back to), a small centred title that fades in once
 * the large one has scrolled away (``data-title-visible``, written by
 * ``useLargeTitleCollapse``), and Settings and ✎ on the right. The title
 * has its own column, like ``PhoneNavBar``'s, so a long name truncates
 * instead of running under it.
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
    <header
      ref={barRef}
      data-sessions-page-bar=""
      className={cn(
        'group/bar mobile-safe-header grid shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-transparent pr-2 transition-colors duration-(--motion-fast) data-title-visible:border-(--color-border)',
        onOpenServers ? 'pl-2' : 'pl-3',
      )}
    >
      <div className="flex min-w-0 justify-start">
        {onOpenServers ? <PhoneBackButton label="Computers" onBack={onOpenServers} /> : <HealthDot labeled chip />}
      </div>
      {/* The large title is the heading; this one only echoes it. */}
      <span
        aria-hidden="true"
        className="max-w-[40vw] truncate text-base font-semibold text-(--color-text) opacity-0 transition-opacity duration-(--motion-fast) group-data-title-visible/bar:opacity-100"
      >
        {name}
      </span>
      <div className="flex min-w-0 items-center justify-end gap-1">{actions}</div>
    </header>
  )
}

/**
 * Under the large title: whether the computer answers (green connected,
 * red not reachable, grey connecting). A tap goes down to Computers.
 */
function SessionsServerLine({ onOpenServers }: { onOpenServers: () => void }) {
  const { name, state, health } = useComputerTitle()
  return (
    <button
      type="button"
      onClick={onOpenServers}
      data-sessions-server=""
      aria-label={`${name}, ${state}. Show computers`}
      className="relative touch-hit -mt-0.5 mb-2 flex max-w-full items-center gap-1.5 rounded-sm text-left text-subhead text-(--color-text-muted) transition-opacity active:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 shrink-0 rounded-full',
          health.isSuccess ? 'bg-(--accent-green-text)' : health.isError ? 'bg-(--color-error)' : 'bg-(--color-text-muted)',
        )}
      />
      <span className="first-letter:uppercase">{state}</span>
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
    <div data-sessions-page-header="" className="px-3 pb-2">
      <h1 ref={titleRef} className="truncate pb-1 pt-0.5 text-large-title font-bold text-(--color-text)">
        {name}
      </h1>
      {onOpenServers && <SessionsServerLine onOpenServers={onOpenServers} />}
      <button
        ref={searchRef}
        type="button"
        onClick={onSearch}
        className="flex h-(--phone-control) w-full items-center gap-1.5 rounded-md bg-(--bg-key) px-2.5 text-left text-xs text-(--color-text-muted) transition-colors hover:bg-(--color-fill-key-hover) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--focus-ring)"
      >
        <Search size={16} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 truncate">Search chats</span>
      </button>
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
      className="flex min-h-(--phone-control) w-full items-center gap-3 px-3 py-2 text-left transition-colors active:bg-(--bg-key)/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--focus-ring)"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-(--color-text)">{label}</span>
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
  return tasks.length === 0 ? 'None yet. Ask in any chat to set one up' : 'Nothing scheduled to run'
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
    <section aria-label={`On ${name}`} data-sessions-page-end="" className="mx-1.5 mt-4 mb-6">
      <h2 className="truncate px-3 pb-1 text-meta font-medium text-(--color-text-muted)">On {name}</h2>
      <div className="divide-y divide-(--color-border-subtle) overflow-hidden rounded-(--radius-card) bg-(--bg-card)">
        <EndRow label="Automations" line={automationsLine(tasks?.tasks)} onClick={onOpenScheduler} />
        <EndRow label="Usage" line={usageLine} onClick={onOpenUsage} />
      </div>
    </section>
  )
}

/** A row of ✎'s hold sheet: a project to start a new chat in. */
export interface NewSessionChoice {
  path: string
  label: string
  /** The workspace a tap on ✎ starts in. */
  current?: boolean
}

/**
 * ✎ New chat, top right. Holding it opens "New chat in…", an action sheet
 * of the projects (DESIGN.md → Menus are action sheets): tap one to start
 * there, or Cancel. A tap, a mouse and a keyboard work as a plain button.
 */
export function SessionsNewChatButton({
  onNewSession,
  onNewSessionIn,
  newSessionChoices = [],
}: {
  onNewSession: () => void
  /** Start a new chat in a project picked from ✎'s hold menu. */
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
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onNewSession}
        aria-label="New chat"
        aria-haspopup={canPickWorkspace ? 'dialog' : undefined}
        aria-expanded={canPickWorkspace ? pickerOpen : undefined}
        data-sessions-new=""
        data-slide-id="new"
        // A finger on ✎ presses it in; the hold that opens the sheet lets it spring back.
        data-pressed={!pickerOpen && newSlide.active === 'new' ? '' : undefined}
        className="relative touch-hit rounded-full! text-(--color-text) transition-[scale] duration-(--motion-base) ease-(--ease-spring-snappy) data-pressed:scale-[0.88] data-pressed:duration-(--motion-fast) data-pressed:ease-(--ease-out)"
      >
        <SquarePen className="size-5" aria-hidden="true" />
      </Button>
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
    <Button type="button" variant="ghost" size="icon" onClick={onOpenSettings} aria-label="Settings" className="relative touch-hit rounded-full! text-(--color-text-2)">
      <Settings className="size-5" aria-hidden="true" />
    </Button>
  )
}
