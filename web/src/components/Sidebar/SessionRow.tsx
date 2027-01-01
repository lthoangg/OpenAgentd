import { memo, useEffect, useMemo, useRef } from 'react'
import type React from 'react'
import { Bot, Loader2, MoreHorizontal, Pin, PinOff, Timer, Trash2 } from 'lucide-react'
import type { SessionResponse } from '@/api/types'
import { useUnreadStore } from '@/stores/useUnreadStore'
import { formatRelativeDate } from '@/utils/format'
import { workspaceLabel } from '@/utils/workspace'
import { useCompactRelative } from '@/hooks/useCompactRelative'
import { automationFoldKey, sessionActivityTime, sessionListTitle } from './helpers'
import { LongPressButton } from '@/components/ui/long-press-button'
import { InlineTitleInput } from '@/components/ui/inline-title-input'
import { AnimatedTitle, useTitleWash } from '@/components/ui/animated-title'
import { Skeleton } from '@/components/ui/skeleton'
import { sessionPrefetchProps } from '@/lib/session-prefetch-row'
import { useComposerDraftPreview } from '@/lib/composer-drafts'
import { SessionStatusMark, sessionStateWord, sessionStatus } from './SessionStatusMark'
import { LIST_ROW_GEOMETRY, ROW_ACTION, listRowSurface, rowActionsReveal } from '@/components/ui/list-row'
import { SwipeRow, type SwipeAction } from '@/components/phone/SwipeRow'
import { cn } from '@/lib/utils'
import { useSidebarPage } from './SidebarPageContext'
import { CountChip } from './CountChip'

function isModifiedPrimaryClick(event: React.MouseEvent): boolean {
  return event.button === 0 && (event.metaKey || event.ctrlKey)
}

/** Where a session's context menu opens: the pointer, or the row for keys. */
export type MenuPoint = Pick<React.MouseEvent, 'clientX' | 'clientY'>

/**
 * Delete, from a row's own key (a keyboard event) or its swipe action (no
 * event). Either way it only asks: the sidebar opens its confirmation.
 */
export type SessionDeleteHandler = (e: React.SyntheticEvent | null, session: SessionResponse) => void

/** The row's actions menu opens under its More button, like a dropdown. */
function menuBelow(button: HTMLElement): MenuPoint {
  const rect = button.getBoundingClientRect()
  return { clientX: rect.left, clientY: rect.bottom + 4 }
}

/**
 * A row on the phone's Sessions screen swipes left to Pin and Delete; any
 * other row (the drawer, desktop) is drawn as it is. A full
 * swipe deletes, as Mail's does.
 */
function SwipeActions({
  actions,
  disabled,
  children,
}: {
  actions: SwipeAction[] | null
  disabled: boolean
  children: React.ReactNode
}) {
  if (!actions) return <>{children}</>
  return (
    <SwipeRow actions={actions} disabled={disabled} fullSwipe className="rounded-control">
      {children}
    </SwipeRow>
  )
}

function SessionRowView({
  session,
  isCurrent,
  isEditing,
  path,
  checkoutName,
  contextLabel = null,
  contextShown = false,
  showDetails = true,
  mobileLongPressActions,
  onSessionSelect,
  onSessionDelete,
  onSessionEdit,
  onSessionRename,
  onSessionRenameCancel,
  onSessionLongPress,
  onSessionContextActions,
  onSessionPinToggle,
  agentRow = false,
  agentsOpen = false,
  onAgentsToggle,
  runRow = false,
  runsOpen = false,
  onRunsToggle,
}: {
  session: SessionResponse
  isCurrent: boolean
  isEditing: boolean
  path: string
  /** Worktree or subfolder the session runs in, when the list spans several checkouts. */
  checkoutName: string | null
  /** Where the session lives (workspace name), for lists across workspaces. */
  contextLabel?: string | null
  /** Keep ``contextLabel`` on the row: in Needs you it says where the question is. */
  contextShown?: boolean
  /**
   * Show the age at rest, and the checkout's name. The workspace is in the row's
   * tooltip (on touch with long-press sheets, which has no tooltip, on the row).
   */
  showDetails?: boolean
  mobileLongPressActions: boolean
  onSessionSelect: (session: SessionResponse, workspacePath: string, event?: React.MouseEvent) => void
  onSessionDelete: SessionDeleteHandler
  onSessionEdit: (session: SessionResponse) => void
  onSessionRename: (session: SessionResponse, title: string) => void
  onSessionRenameCancel: () => void
  onSessionLongPress: (session: SessionResponse) => void
  onSessionContextActions: (session: SessionResponse, at: MenuPoint) => void
  /** Pin or unpin; omit to leave the row without a pin action. */
  onSessionPinToggle?: (session: SessionResponse) => void
  /** An agent's row under its lead: its handle follows the title. */
  agentRow?: boolean
  /** The session's agents are unfolded under it. */
  agentsOpen?: boolean
  /** Fold or unfold the session's agents; omit to leave the row without its agents chip. */
  onAgentsToggle?: (sessionId: string) => void
  /** A run's row in its automation's fold: its title ("Run 6") is enough. */
  runRow?: boolean
  /** The automation's runs are unfolded under this row. */
  runsOpen?: boolean
  /**
   * Fold or unfold the runs of the automation this row stands for (its
   * ``automation`` summary, on a list that folds runs), by
   * ``automationFoldKey``; omit to show the row as a plain session.
   */
  onRunsToggle?: (foldKey: string) => void
}) {
  const unread = useUnreadStore((state) => state.ids.includes(session.id))
  const failed = useUnreadStore((state) => state.failed.includes(session.id))
  const status = sessionStatus(session, unread, failed)
  const sessionTitle = session.title || 'Untitled'
  const rowRef = useRef<HTMLDivElement>(null)
  useTitleWash(rowRef, session.id, sessionTitle)
  // The tooltip and the age at rest both say when the session was last used.
  const activityAt = sessionActivityTime(session)
  const sessionDate = formatRelativeDate(activityAt)
  const sessionAge = useCompactRelative(activityAt)
  const pinned = Boolean(session.pinned_at)
  const canPin = Boolean(onSessionPinToggle)
  // The Sessions screen (``page``): Pin and Delete behind a left swipe, Delete
  // last, at the edge. A session still asks before it is deleted, and the
  // row stays put while it is renamed or a chat covers the screen.
  const page = useSidebarPage()
  // Unsent text waiting in a session's composer. The open session's draft is
  // on screen, so it carries no mark, unless the phone's Sessions screen
  // covers the chat.
  const draftPreview = useComposerDraftPreview(session.id)
  const draft = isCurrent && !page?.active ? null : draftPreview
  const swipeActions: SwipeAction[] | null = page
    ? [
        ...(canPin
          ? [{
              id: 'pin',
              label: pinned ? 'Unpin' : 'Pin',
              icon: pinned ? PinOff : Pin,
              // Neutral: only Delete is loud, as Mail's Flag beside Trash is not.
              tone: 'neutral' as const,
              onAction: () => onSessionPinToggle?.(session),
            }]
          : []),
        { id: 'delete', label: 'Delete', icon: Trash2, tone: 'destructive' as const, onAction: () => onSessionDelete(null, session) },
      ]
    : null
  // Touch without long-press sheets has no hover: keep actions visible there.
  const actionsVisibility = mobileLongPressActions ? 'hidden' : rowActionsReveal('row')
  const metaVisibility = mobileLongPressActions
    ? ''
    : 'group-hover/row:hidden group-has-focus-visible/row:hidden pointer-coarse:hidden'
  // Touch shows ⋯ at all times and drops the meta for it, but the pin mark
  // is small and says why the row is where it is, so it stays.
  // The row's state is its leading mark (! spinner dot ✗); the word is only
  // in the tooltip, so the meta slot keeps the age.
  const stateWord = sessionStateWord(status)
  // "Show details" off hides the age; the tooltip still carries it.
  const ageVisibility = showDetails ? metaVisibility : 'hidden'

  const sentFrom = session.sent_from ?? null
  const sentFromName = sentFrom ? workspaceLabel(sentFrom.workspace) : null
  const agents = onAgentsToggle && session.agents && session.agents.count > 0 ? session.agents : null
  // An agent's handle, and the workspace it works in when not its lead's.
  const handle = agentRow ? session.agent_name : null
  // An agent's title starts with its handle (`agent#2: Map the flow`); the
  // row shows the handle at the end instead, so the task leads.
  const handlePrefix = agentRow && session.agent_name ? `${session.agent_name}: ` : null
  // The row that stands for an automation's runs is named after the
  // automation; a run elsewhere says which automation it is from.
  const automation = onRunsToggle && session.automation ? session.automation : null
  const listTitle = automation ? automation.name : runRow ? sessionTitle : sessionListTitle(session)
  const rowTitle = handlePrefix && sessionTitle.startsWith(handlePrefix) ? sessionTitle.slice(handlePrefix.length) : listTitle
  const runsChip = automation && automation.runs > 1 ? automation : null
  return (
    // data-flip-id: the list slides this row when it moves.
    <div className="space-y-px" data-flip-id={session.id}>
      {/* The row's own markup is wrapped, not re-indented, so a diff of it
          stays readable; off the page the wrapper renders nothing. */}
      <SwipeActions actions={swipeActions} disabled={!page?.active || isEditing}>
      <div
        ref={rowRef}
        data-session-row
        className={`group/row flex h-(--spacing-list-row) items-center rounded-control pr-1 transition-colors duration-(--motion-instant) ${listRowSurface(isCurrent)}`}
      >
        {/* The title keeps its natural width (basis auto) so, when space
            runs out, the names beside it give way first. */}
        <div className="min-w-0 flex-[1_1_auto]">
        {isEditing ? (
          <div className="flex h-(--spacing-list-row) min-w-0 items-center gap-2 px-2 text-xs">
            <SessionStatusMark status={status} />
            <InlineTitleInput
              initial={session.title || ''}
              label="Session title"
              onSubmit={(title) => onSessionRename(session, title)}
              onCancel={onSessionRenameCancel}
              className="h-6 flex-1"
            />
          </div>
        ) : (
        // A ``title``, drawn by the app's title layer: a long session list
        // mounted a full tooltip component per row.
        <LongPressButton
                title={[automation ? `${automation.name}, ${sessionTitle}` : rowTitle, session.read_only && 'read-only', stateWord, contextLabel, checkoutName, sessionDate, draft && `Draft: ${draft}`].filter(Boolean).join(', ')}
                enabled={mobileLongPressActions}
                onLongPress={() => onSessionLongPress(session)}
                type="button"
                data-sidebar-session=""
                aria-current={isCurrent ? 'page' : undefined}
                {...(isCurrent ? {} : sessionPrefetchProps(session.id, session.workspace))}
                onMouseDown={(e) => {
                  if (!isModifiedPrimaryClick(e)) return
                  onSessionSelect(session, path, e)
                }}
                onClick={(e) => {
                  if (isModifiedPrimaryClick(e)) return
                  onSessionSelect(session, path, e)
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  onSessionEdit(session)
                }}
                onContextMenu={(e) => {
                  if (mobileLongPressActions) return
                  e.preventDefault()
                  onSessionContextActions(session, e)
                }}
                className={`${LIST_ROW_GEOMETRY} transition-colors`}
              >
                <SessionStatusMark status={status} />
                <AnimatedTitle
                  text={rowTitle}
                  sessionId={session.id}
                  className={`flex-auto ${isCurrent || status !== 'idle' ? 'text-(--color-text)' : ''}`}
                />
                {handle && (
                  <span data-agent-handle className="flex max-w-[60%] shrink-0 gap-1 pl-1 text-meta text-(--color-text-muted)">
                    <span className="shrink-0">{handle}</span>
                    {contextLabel && <span className="min-w-0 truncate" aria-hidden="true">{contextLabel}</span>}
                  </span>
                )}
                {/* Inside the button, so a click on the name opens the row. It takes
                    the width it needs up to a cap: beside a long title, a name that
                    gave way was cut to about five letters. */}
                {checkoutName && showDetails && (
                  <span data-checkout-tag className="max-w-18 shrink-0 truncate font-mono phone:max-w-24 phone:font-sans text-meta text-(--color-text-muted)" aria-hidden="true">
                    {checkoutName}
                  </span>
                )}
                {checkoutName && <span className="sr-only">{`, in ${checkoutName}`}</span>}
                {contextLabel && <span className="sr-only">{`, in ${contextLabel}`}</span>}
                {sentFromName && <span className="sr-only">{`, sent from ${sentFromName}`}</span>}
                {pinned && <span className="sr-only">, pinned</span>}
                {session.goal_status && <span className="sr-only">{`, goal ${session.goal_status}`}</span>}
                {draft && <span className="sr-only">{`, draft: ${draft}`}</span>}
              </LongPressButton>
        )}
        </div>
        {/* Meta slot: at rest it reads the age and nothing else; hover/focus
            swaps it for the row actions in the same place, so neither
            covers the title. The session's workspace is in the row's
            tooltip. Touch with
            long-press sheets has no tooltip and no hover, so there the place
            stays on the row, after the title, giving way first when narrow. */}
        {(mobileLongPressActions || contextShown) && contextLabel && !agentRow && !runRow && !isEditing && (
          <span
            data-context-label
            className={cn('max-w-24 truncate text-meta text-(--color-text-muted)', contextShown ? `shrink-0 ${metaVisibility}` : `ml-1 min-w-8 shrink-2 ${ageVisibility}`, status === 'running' && 'pr-1')}
            aria-hidden="true"
          >
            {contextLabel}
          </span>
        )}
        {/* Where the work came from: stays put on hover (it is a link),
            and opens the session that sent it. */}
        {sentFrom && sentFromName && !isEditing && (
          <button
            type="button"
            data-sent-from={sentFrom.session_id}
            onClick={(e) => {
              e.stopPropagation()
              onSessionSelect(
                { id: sentFrom.session_id, workspace: sentFrom.workspace, title: sentFrom.title ?? null, agent_name: null, created_at: null, updated_at: null },
                sentFrom.workspace,
                e,
              )
            }}
            className="ml-1 inline-flex min-w-8 max-w-24 shrink-2 items-center gap-0.5 rounded-md text-meta text-(--color-text-muted) hover:text-(--color-text)"
            aria-label={`Open the session that sent this, in ${sentFromName}`}
            title={`Sent from ${sentFrom.title ? `"${sentFrom.title}" in ` : ''}${sentFromName}`}
          >
            <span className="truncate">{sentFromName}</span>
          </button>
        )}
        {/* No pin mark: a pinned row already sits under Pinned (rows carry
            no icons, design/redesign.md → Stage icons and words). */}
        {/* The state is the leading mark, not a word here: a word only
            repeated the mark and squeezed the title. A running row shows its
            spinner alone. The goal stays in the row's accessible name
            (sr-only above). */}
        {/* A draft takes the age's place, and stays with "Show details" off:
            it is work the user left, not a detail. */}
        {/* The agents it started fold under it: the chip counts them, carries
            their liveliest state, and folds them. It stays on hover. */}
        {agents && !isEditing && (
          <CountChip
            icon={Bot}
            count={agents.count}
            active={agentsOpen}
            expanded={agentsOpen}
            mark={agents.needs_you
              ? <span data-agents-needs-you className="size-1.5 shrink-0 rounded-full bg-(--accent-orange-text)" aria-hidden="true" />
              : agents.running ? <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" /> : undefined}
            aria-expanded={agentsOpen}
            aria-label={`${agentsOpen ? 'Fold' : 'Show'} ${agents.count} ${agents.count === 1 ? 'agent' : 'agents'} of ${sessionTitle}${agents.needs_you ? ', one needs you' : agents.running ? ', working' : ''}`}
            title={agentsOpen ? 'Fold agents' : 'Show agents'}
            onClick={(e) => {
              e.stopPropagation()
              onAgentsToggle?.(session.id)
            }}
            className="shrink-0"
          />
        )}
        {/* An automation's runs fold under the row that stands for them,
            as agents do under their lead. */}
        {runsChip && automation && !isEditing && (
          <CountChip
            icon={Timer}
            count={runsChip.runs}
            active={runsOpen}
            expanded={runsOpen}
            mark={runsChip.needs_you
              ? <span data-runs-needs-you className="size-1.5 shrink-0 rounded-full bg-(--accent-orange-text)" aria-hidden="true" />
              : runsChip.running ? <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" /> : undefined}
            aria-expanded={runsOpen}
            aria-label={`${runsOpen ? 'Fold' : 'Show'} ${runsChip.runs} runs of ${automation.name}${runsChip.needs_you ? ', one needs you' : runsChip.running ? ', running' : ''}`}
            title={runsOpen ? 'Fold runs' : 'Show runs'}
            onClick={(e) => {
              e.stopPropagation()
              onRunsToggle?.(automationFoldKey(session.workspace ?? path, automation.name))
            }}
            className="shrink-0"
          />
        )}
        {!isEditing && status !== 'running' && draft && (
          <span data-draft-mark className={`shrink-0 pl-1 pr-1 text-meta text-(--color-text-muted) ${metaVisibility}`} aria-hidden="true">
            Draft
          </span>
        )}
        {/* An agent's row ends with its handle, not an age. */}
        {/* At rest, the room More takes on hover, so the agents chip does not
            move under the pointer. */}
        {!isEditing && agentRow && agents && <span className={`w-6 shrink-0 ${metaVisibility}`} aria-hidden="true" />}
        {!isEditing && status !== 'running' && !draft && !agentRow && sessionAge && (
          <span className={`shrink-0 pl-1 pr-1 text-meta tabular-nums text-(--color-text-muted) ${ageVisibility}`} aria-hidden="true">
            {sessionAge}
          </span>
        )}
        <div className={`shrink-0 items-center ${isEditing ? 'hidden' : actionsVisibility}`}>
          {/* One action on hover: Pin is in More, so the title keeps the room. */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onSessionContextActions(session, menuBelow(e.currentTarget))
            }}
            // The Sessions screen has a hold and a swipe for this; the
            // title keeps the room.
            className={cn(ROW_ACTION, page && 'hidden')}
            aria-haspopup="menu"
            aria-label={`More actions for ${sessionTitle}`}
            title="More"
          >
            <MoreHorizontal size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      </SwipeActions>

    </div>
  )
}

/** Memoized: the sidebar re-renders often; unchanged session rows need not. */
export const SessionRow = memo(SessionRowView)

export type SessionHandlers = Pick<
  React.ComponentProps<typeof SessionRowView>,
  | 'onSessionSelect' | 'onSessionDelete' | 'onSessionEdit' | 'onSessionRename' | 'onSessionRenameCancel'
  | 'onSessionLongPress' | 'onSessionContextActions' | 'onSessionPinToggle'
>

/**
 * The sidebar passes inline callbacks; rows get stable wrappers that call
 * the latest ones, so ``memo`` can skip rows whose session did not change.
 */
export function useStableSessionHandlers(latest: SessionHandlers): SessionHandlers {
  const handlersRef = useRef<SessionHandlers>(latest)
  useEffect(() => {
    handlersRef.current = latest
  })
  // Rows show a pin action only when the caller handles pins.
  const handlesPins = Boolean(latest.onSessionPinToggle)
  return useMemo<SessionHandlers>(() => ({
    onSessionSelect: (session, workspacePath, event) => handlersRef.current.onSessionSelect(session, workspacePath, event),
    onSessionDelete: (event, session) => handlersRef.current.onSessionDelete(event, session),
    onSessionEdit: (session) => handlersRef.current.onSessionEdit(session),
    onSessionRename: (session, title) => handlersRef.current.onSessionRename(session, title),
    onSessionRenameCancel: () => handlersRef.current.onSessionRenameCancel(),
    onSessionLongPress: (session) => handlersRef.current.onSessionLongPress(session),
    onSessionContextActions: (session, event) => handlersRef.current.onSessionContextActions(session, event),
    ...(handlesPins
      ? { onSessionPinToggle: (session: SessionResponse) => handlersRef.current.onSessionPinToggle?.(session) }
      : {}),
  }), [handlesPins])
}

/**
 * Paging is an explicit row rather than an IntersectionObserver inside a
 * nested scroll box: the sidebar keeps a single scroller and every session
 * page is one deliberate click (or Enter) away. `count` is how many rows the
 * click adds, when the server says. While the page loads, placeholder rows
 * stand where its sessions will land (Rulebook 10), above the row, which
 * keeps its words (and focus) and waits. `label` replaces the words, for the
 * same row folding a list back ("Show fewer").
 */
export function ShowMoreRow({ loading, count = null, label, onLoadMore }: { loading: boolean; count?: number | null; label?: string; onLoadMore: () => void }) {
  const text = label ?? (count ? `Show ${count} more` : 'Show more')
  return (
    <>
    {loading && <SessionRowsSkeleton rows={Math.min(count ?? 3, 3)} />}
    <button
      type="button"
      onClick={() => { if (!loading) onLoadMore() }}
      disabled={loading}
      className="flex h-6 w-full items-center gap-2 rounded-control px-2 text-left text-meta text-(--color-text-muted) transition-colors hover:bg-(--color-fill-hover) hover:text-(--color-text) disabled:cursor-default pointer-coarse:h-(--spacing-list-row)"
      aria-busy={loading || undefined}
    >
      {/* The status-mark slot, so the label lines up with the titles. */}
      <span className="flex size-3 shrink-0 items-center justify-center" aria-hidden="true" />
      {text}
    </button>
    </>
  )
}

const SKELETON_TITLE_WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3']

/**
 * Placeholder rows while a session list loads: row geometry, a status-mark
 * dot and a title bar, so the real rows land without the list jumping.
 */
export function SessionRowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div role="status" aria-label="Loading sessions" data-session-skeleton className="oa-fade-in-late space-y-px">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} aria-hidden="true" className="flex h-(--spacing-list-row) items-center gap-2 px-2">
          <span className="flex size-3 shrink-0 items-center justify-center">
            <Skeleton className="size-1.5 rounded-full" />
          </span>
          <Skeleton className={`h-2.5 ${SKELETON_TITLE_WIDTHS[index % SKELETON_TITLE_WIDTHS.length]}`} />
        </div>
      ))}
    </div>
  )
}

/**
 * The open new-session draft: current, not saved yet, so it has no actions.
 * It becomes a real row when the first message creates the session.
 */
export function DraftSessionRow({ label = null, code = false }: {
  label?: string | null
  /** The label is a worktree's name, in the code font like its rows' tags. */
  code?: boolean
}) {
  return (
    <div
      data-draft-session
      aria-current="page"
      className={`${LIST_ROW_GEOMETRY} ${listRowSurface(true)}`}
    >
      <span className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">New session</span>
      {label && <span title={label} className={cn('max-w-[40%] shrink-0 truncate text-meta text-(--color-text-muted)', code && 'font-mono phone:font-sans')}>{label}</span>}
    </div>
  )
}
