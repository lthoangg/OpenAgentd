// Not compiled, as when this code was part of Sidebar, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
/**
 * The workspace tree: Chat, then each repository as a row (the chevron
 * folds, the name opens its latest session, the worktree chip picks a
 * checkout, + and ⋯ act on it) over the sessions of its checkouts. Also the
 * tree's load error, empty state and loading rows. With workspace groups,
 * each group is a foldable section of its workspaces (a workspace in
 * several sits under the first), then "Other" for the rest.
 *
 * On the phone's Chats screen (``page``) a workspace is a group instead, as
 * iOS lists group: its name as a small heading (a tap or a hold opens its
 * actions sheet), the worktree chip beside it, and its latest three chats in
 * a card under it, then "Show all N". Nothing folds there.
 *
 * Workspaces whose folder is gone leave the list for one "N missing
 * folders" row at its end (a card on the page), which unfolds to them; it
 * opens by itself while the workspace on screen is one of them.
 * Workspaces idle for two weeks fold the same way under "N older
 * workspaces", before it; the workspace on screen is never among them.
 */
import { Fragment, useState, type Dispatch, type SetStateAction } from 'react'
import type { ReactNode } from 'react'
import { ChevronRight, FolderPlus, GitBranch, Loader2, MessageCircle, MoreHorizontal, Plus } from 'lucide-react'
import type { SessionResponse, WorkspaceGroup } from '@/api/types'
import { needsYouSessions, runningSessions, sessionActivity, sessionWorking } from '@/lib/active-sessions'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'
import { cn } from '@/lib/utils'
import { useRecentInput } from '@/hooks/useRecentInput'
import { useSidebarViewStore } from '@/stores/useSidebarViewStore'
import { workspaceLabel } from '@/utils/workspace'
import { Button } from '@/components/ui/button'
import { Collapsible } from '@/components/ui/collapsible'
import { EmptyState } from '@/components/ui/empty-state'
import { LongPressButton } from '@/components/ui/long-press-button'
import { LoadError } from '@/components/ui/load-error'
import { ROW_ACTION, ROW_TEXT_ACTION, listRowSurface, rowActionsReveal } from '@/components/ui/list-row'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CountChip } from './CountChip'
import { groupColor } from './groupColor'
import { checkoutCountLabel, isOlderWorkspace, orderWorkspacePaths, repositoryCheckouts, sessionActivityTime, sourceWorkspacePaths } from './helpers'
import { isRemoving, type Removals } from './worktree-removal-state'
import { MissingBadge } from './MissingBadge'
import { SessionStatusMark } from './SessionStatusMark'
import { TREE_INDENT_PX } from './tree-indent'
import type { SessionActions } from './useSessionActions'
import { NO_GROUPS, type WorkspaceTreeState } from './useWorkspaceTree'
import type { WorkspaceMenuTarget } from './WorkspaceActionsMenu'
import { WorkspaceGroupDots, workspaceGroupsLabel } from './WorkspaceGroupDots'
import { WorkspaceSessionList } from './WorkspaceSessionList'

/** The first load's placeholder tree: name widths of two workspaces and their sessions. */
const SKELETON_WORKSPACES: ReadonlyArray<{ name: string; sessions: readonly string[] }> = [
  { name: 'w-2/5', sessions: ['w-3/4', 'w-1/2', 'w-2/3'] },
  { name: 'w-1/3', sessions: ['w-3/5', 'w-1/2'] },
]
/** The phone's Chats: chats a workspace group shows before "Show all N". */
const PAGE_GROUP_CHATS = 3

export function WorkspaceTree({
  tree,
  onOpenWorkspace,
  sessionsByWorkspace,
  removedWorktreePaths,
  removals,
  checkoutFilter,
  selectCheckout,
  checkoutMenuRepo,
  setCheckoutMenu,
  activeWorkspace,
  activeWorktreeSource,
  expandedWorkspaces,
  toggleWorkspaceExpanded,
  pendingWorkspace,
  openWorkspaceLatest,
  newSessionIn,
  setMobileWorkspaceActions,
  setDesktopWorkspaceActions,
  isMobile,
  page = false,
  settling = false,
  noChats,
  mobileLongPressActions,
  currentSessionId,
  showDetails,
  draftWorkspace,
  editingSessionId,
  sessionRowHandlers,
}: {
  tree: WorkspaceTreeState
  onOpenWorkspace: () => void
  sessionsByWorkspace: Map<string, SessionResponse[]>
  /** Worktrees deleted here, kept off the rows while a stale tree lists them. */
  removedWorktreePaths: Set<string>
  /** Every worktree removal, by directory: a repository's chip spins while one of its checkouts is being deleted. */
  removals: Removals
  /** Repository path → the one checkout its list shows. */
  checkoutFilter: Record<string, string>
  selectCheckout: (repository: string, checkout: string | null) => void
  /** The repository whose checkout menu is open. */
  checkoutMenuRepo: string | undefined
  setCheckoutMenu: (menu: { repo: string; x: number; y: number }) => void
  activeWorkspace: string | null
  activeWorktreeSource: string | null | undefined
  expandedWorkspaces: Set<string>
  toggleWorkspaceExpanded: (path: string) => void
  /** A folder from Open workspace… still being added, whose row spins. */
  pendingWorkspace: string | null
  openWorkspaceLatest: (path: string, listPaths: readonly string[], sessionTarget: string) => Promise<void>
  newSessionIn: (path: string) => void
  setMobileWorkspaceActions: Dispatch<SetStateAction<(WorkspaceMenuTarget & { kind: 'main' | 'chat' }) | null>>
  setDesktopWorkspaceActions: Dispatch<SetStateAction<(WorkspaceMenuTarget & { x: number; y: number }) | null>>
  isMobile: boolean
  /** The phone's Chats screen: workspaces as groups (see the module comment). */
  page?: boolean
  /** The page's first load is not over (``usePageSettling``): groups wait behind the placeholder. */
  settling?: boolean
  /** The server has no chats at all (its whole session list loaded empty). */
  noChats: boolean
  mobileLongPressActions: boolean
  currentSessionId?: string
  showDetails: boolean
  draftWorkspace: string | null
  editingSessionId: string | null
  sessionRowHandlers: SessionActions['sessionRowHandlers']
}) {
  const {
    workspaceTreeFailed,
    workspaceTreePending,
    workspaceTreeRetrying,
    refetchWorkspaceTree,
    workspaceTree,
    workspaceByPath,
    workspaceGroups,
    groupsOf,
    chatWorkspace,
    isChatPath,
    visibleWorkspaces,
  } = tree
  const collapsedGroups = useSidebarViewStore((s) => s.collapsedGroups)
  const toggleGroupCollapsed = useSidebarViewStore((s) => s.toggleGroupCollapsed)
  // The page lists a chat that waits or runs under Needs you or Running; its
  // workspace's short list leaves it out.
  const activeSessions = useActiveSessionsQuery().data
  const elsewhereIds = page
    ? new Set([...needsYouSessions(activeSessions), ...runningSessions(activeSessions)].map((session) => session.id))
    : undefined

  // Chat, then repositories in a workspace group, then the rest; each part
  // most recently active first.
  const sourceWorkspaces = [
    ...(chatWorkspace ? [chatWorkspace.path] : []),
    ...orderWorkspacePaths(
      sourceWorkspacePaths(workspaceTree, removedWorktreePaths)
        .filter((path) => !isChatPath(path)),
      workspaceByPath,
      workspaceGroups.map((group) => group.id),
      sessionsByWorkspace,
    ),
  ]
  // The phone's Chats lists workspaces that have chats (gallery page 5). With
  // none anywhere, it says what to do instead of a bare heading.
  const noChatsOnPhone = isMobile && noChats && sourceWorkspaces.length > 0
  const isMissing = (path: string) => Boolean(workspaceByPath.get(path)?.missing)
  const now = Date.now()
  const isOlder = (path: string) =>
    !isChatPath(path) && path !== activeWorkspace && path !== activeWorktreeSource
    && isOlderWorkspace(workspaceByPath.get(path)?.last_activity_at, now)
  const presentWorkspaces = sourceWorkspaces.filter((path) => !isMissing(path))
  const olderWorkspaces = presentWorkspaces.filter(isOlder)
  const listedWorkspaces = presentWorkspaces.filter((path) => !isOlder(path))
  const [olderOpen, setOlderOpen] = useState(false)
  const olderLabel = `${olderWorkspaces.length} older workspace${olderWorkspaces.length === 1 ? '' : 's'}`
  const missingWorkspaces = sourceWorkspaces.filter(isMissing)
  const activeIsMissing = missingWorkspaces.some((path) => path === activeWorkspace || path === activeWorktreeSource)
  // Folded until opened; null follows the workspace on screen.
  const [missingChoice, setMissingOpen] = useState<boolean | null>(null)
  const missingOpen = missingChoice ?? activeIsMissing
  const missingLabel = `${missingWorkspaces.length} missing folder${missingWorkspaces.length === 1 ? '' : 's'}`

  const renderWorkspace = (path: string, inFold = false, sectionGroup: string | null = null) => {
        // Chat is pinned and not a repository: no worktrees, no rename, no
        // removal — only the expand toggle and "New session" apply.
        const sourceIsChat = isChatPath(path)
        const sourceLabel = sourceIsChat ? (chatWorkspace?.name ?? path) : workspaceLabel(path)
        // The section's heading names its group: the row's dots name the others.
        const sourceGroups = sourceIsChat ? NO_GROUPS : groupsOf(path).filter((group) => group.id !== sectionGroup)
        const checkouts = repositoryCheckouts(path, workspaceByPath.get(path), removedWorktreePaths, checkoutFilter[path])
        const { worktrees, selectedWorktree } = checkouts
        const allCheckoutPaths = [path, ...worktrees.map((item) => item.path)]
        // "New session" starts where the list points: the selected checkout.
        const sessionTarget = checkouts.selected ?? path
        const sourceIsActive = path === activeWorkspace || path === activeWorktreeSource
        const sourceIsExpanded = expandedWorkspaces.has(path)
        const sourceIsPending = pendingWorkspace !== null && allCheckoutPaths.includes(pendingWorkspace)
        const worktreeIsRemoving = allCheckoutPaths.some((checkout) => isRemoving(removals, checkout))
        const sourceRunningSessions = checkouts.listPaths
          .flatMap((checkout) => sessionsByWorkspace.get(checkout) ?? [])
          .filter(sessionWorking)
          .sort((a, b) => (sessionActivityTime(b) ?? '').localeCompare(sessionActivityTime(a) ?? ''))
        const sourceHasRunningSession = sourceRunningSessions.length > 0
        // The row says when a session inside waits on you or works: always
        // on touch, and while the workspace is folded with a mouse.
        const sourceWaitingCount = checkouts.listPaths
          .flatMap((checkout) => sessionsByWorkspace.get(checkout) ?? [])
          .filter((session) => sessionActivity(session) === 'needs_input').length
        const sourceMissing = Boolean(workspaceByPath.get(path)?.missing)
        const worktreeChipHint = checkouts.selected
          ? `Showing ${selectedWorktree?.name ?? 'the workspace'} only · change worktree`
          : `Showing the workspace and ${checkoutCountLabel(worktrees).replace(' · ', ' and ')}`
        const openActions = () => setMobileWorkspaceActions({ path, sessionPath: sessionTarget, kind: sourceIsChat ? 'chat' : 'main' })
        const worktreeChip = worktrees.length > 0 && (
          <CountChip
            icon={GitBranch}
            count={worktrees.length}
            active={Boolean(checkouts.selected)}
            mark={worktreeIsRemoving ? <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" /> : undefined}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              setCheckoutMenu({ repo: path, x: rect.left, y: rect.bottom + 4 })
            }}
            aria-haspopup="menu"
            aria-expanded={checkoutMenuRepo === path}
            aria-label={checkoutCountLabel(worktrees)}
            aria-description={`${sourceLabel}: ${worktreeChipHint}`}
          />
        )

        if (page) {
          return (
            <div key={path} className="relative mt-1" data-sidebar-workspace-group="" data-hide-when-empty={inFold ? undefined : ''}>
              {/* The group's heading: the name is the way to its actions
                  (New session here, worktrees, Hide), a tap or a hold, as rows
                  on a phone have no ⋯. Lined up with the other headings. */}
              <div className="flex h-(--spacing-list-row) items-center gap-1 pr-3">
                <h3 className="flex h-full min-w-0 flex-1">
                  <LongPressButton
                    enabled
                    onLongPress={openActions}
                    type="button"
                    data-sidebar-workspace=""
                    onClick={openActions}
                    aria-haspopup="dialog"
                    aria-label={`Actions for ${sourceLabel}`}
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-control pl-3 text-left text-xs font-semibold text-(--color-text-muted) transition-colors active:text-(--color-text)"
                  >
                    <span className="truncate">{sourceLabel}</span>
                    {sourceMissing && <MissingBadge />}
                    <WorkspaceGroupDots groups={sourceGroups} />
                    {sourceIsPending && <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" />}
                  </LongPressButton>
                </h3>
                {worktreeChip}
              </div>
              {/* The card shares the list end's inset (``mx-1.5``). */}
              <div data-workspace-card="" className="mx-1.5 overflow-hidden rounded-surface bg-(--bg-card) p-0.5">
                {checkouts.selected && (
                  <FilterStrip
                    name={selectedWorktree?.name ?? 'Main workspace'}
                    showAllLabel={`Show all worktrees in ${sourceLabel}`}
                    onShowAll={() => selectCheckout(path, null)}
                  />
                )}
                <WorkspaceSessionList
                  path={checkouts.listPaths[0]}
                  paths={checkouts.listPaths}
                  checkoutNames={checkouts.selected ? undefined : checkouts.worktreeNames}
                  currentSessionId={currentSessionId}
                  runningSessions={sourceRunningSessions}
                  limit={PAGE_GROUP_CHATS}
                  elsewhereIds={elsewhereIds}
                  label={sourceLabel}
                  showDetails={showDetails}
                  draftActive={draftWorkspace !== null && checkouts.listPaths.includes(draftWorkspace)}
                  mobileLongPressActions={mobileLongPressActions}
                  editingSessionId={editingSessionId}
                  className="space-y-px"
                  {...sessionRowHandlers}
                />
              </div>
            </div>
          )
        }

        return (
          <div key={path} className="relative" data-sidebar-workspace-group="" data-hide-when-empty={isMobile && !inFold ? '' : undefined}>
            <div className={cn('group mx-1.5 flex h-(--spacing-list-row) items-center rounded-control', listRowSurface())}>
              {/* The chevron folds; the name opens. Keyboard users fold with
                  ←/→ on the name, so the chevron is not a Tab stop. Its
                  padding keeps it over the session guide below. */}
              <button
                type="button"
                tabIndex={-1}
                data-sidebar-workspace-toggle=""
                onClick={() => toggleWorkspaceExpanded(path)}
                className="flex h-full shrink-0 items-center rounded-control pl-1.5 pr-1 text-(--color-text-muted) hover:text-(--color-text) pointer-coarse:pr-4.75"
                aria-expanded={sourceIsExpanded}
                aria-label={`${sourceIsExpanded ? 'Collapse' : 'Expand'} workspace ${sourceLabel}`}
              >
                <FoldChevron open={sourceIsExpanded} />
              </button>
              <Tooltip className="h-full min-w-0 flex-1">
                <TooltipTrigger
                  className="h-full min-w-0 flex-1"
                  render={
                    <LongPressButton
                      enabled={mobileLongPressActions}
                      // Chat gets the sheet too, just a narrower one: on
                      // touch the inline "+" is hidden, so this is the only
                      // way left to start a new chat session.
                      onLongPress={() => setMobileWorkspaceActions({ path, sessionPath: sessionTarget, kind: sourceIsChat ? 'chat' : 'main' })}
                      type="button"
                      data-sidebar-workspace=""
                      onClick={() => { void openWorkspaceLatest(path, checkouts.listPaths, sessionTarget) }}
                      onKeyDown={(event) => {
                        const expandKey = event.key === 'ArrowRight' && !sourceIsExpanded
                        const collapseKey = event.key === 'ArrowLeft' && sourceIsExpanded
                        if (expandKey || collapseKey) {
                          event.preventDefault()
                          toggleWorkspaceExpanded(path)
                        }
                      }}
                      onContextMenu={(event) => {
                        if (mobileLongPressActions || sourceIsChat) return
                        event.preventDefault()
                        setDesktopWorkspaceActions({ path, sessionPath: sessionTarget, x: event.clientX, y: event.clientY })
                      }}
                      className="flex h-full min-w-0 flex-1 items-center gap-1.5 truncate rounded-control pr-1.5 text-left text-xs"
                      aria-label={`Open workspace ${sourceLabel}`}
                      aria-description={sourceIsExpanded ? 'Expanded' : 'Collapsed'}
                    >
                      {/* A folder that is gone reads muted, with a ⚠ after it
                          (its tooltip says where it was). */}
                      <span
                        className={cn(
                          'truncate',
                          sourceMissing
                            ? 'text-(--color-text-muted)'
                            : sourceIsActive ? 'text-(--color-text)' : 'text-(--color-text-2) group-hover:text-(--color-text)',
                        )}
                      >
                        {sourceLabel}
                      </span>
                      {sourceMissing && <MissingBadge />}
                      <WorkspaceGroupDots groups={sourceGroups} />
                      {(mobileLongPressActions || !sourceIsExpanded) && (sourceWaitingCount > 0 || sourceHasRunningSession) && (
                        <span data-workspace-status="" className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-meta tabular-nums text-(--color-text-muted)">
                          <SessionStatusMark
                            status={sourceWaitingCount > 0 ? 'needs_input' : 'running'}
                            label={sourceWaitingCount > 0 ? `${sourceWaitingCount} waiting for you` : `${sourceRunningSessions.length} running`}
                          />
                          <span aria-hidden="true">{sourceWaitingCount > 0 ? sourceWaitingCount : sourceRunningSessions.length}</span>
                        </span>
                      )}
                      {sourceIsPending && (
                        <span>
                          <Loader2 size={12} className="shrink-0 animate-spin text-(--color-text-muted)" aria-hidden="true" />
                        </span>
                      )}
                    </LongPressButton>
                  }
                />
                <TooltipContent>
                  {sourceIsChat ? 'Chat workspace' : sourceMissing ? `Folder not found at ${path}` : path}
                  {sourceGroups.length > 0 && <span className="block">{workspaceGroupsLabel(sourceGroups)}</span>}
                </TooltipContent>
              </Tooltip>
              {worktrees.length > 0 && (
                // Always visible and always compact (branch icon + worktree
                // count, the pill every row count uses), so the repository
                // name keeps the row; a filter shows as the chip's fill and
                // as a row atop the list.
                <Tooltip>
                  <TooltipTrigger
                    render={worktreeChip || undefined}
                  />
                  <TooltipContent>{worktreeChipHint}</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      onClick={() => newSessionIn(sessionTarget)}
                      // Like session rows, the actions take no room at rest,
                      // so the folder name keeps the whole row.
                      className={`ml-1 ${ROW_ACTION} ${mobileLongPressActions ? 'hidden' : rowActionsReveal('')}`}
                      aria-label={selectedWorktree ? `New session in worktree ${selectedWorktree.name}` : `New session in ${sourceLabel}`}
                    >
                      <Plus size={12} aria-hidden="true" />
                    </button>
                  }
                />
                <TooltipContent>{selectedWorktree ? `New session in ${selectedWorktree.name}` : 'New session'}</TooltipContent>
              </Tooltip>
              {sourceIsChat ? (
                // Chat has no actions menu; hold its slot so the + lines up
                // with every other workspace row.
                !mobileLongPressActions && <span aria-hidden="true" className={`mr-1 w-6 shrink-0 pointer-coarse:w-9 ${rowActionsReveal('')}`} />
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        onClick={(event) => {
                          if (isMobile) {
                            setMobileWorkspaceActions({ path, sessionPath: sessionTarget, kind: 'main' })
                            return
                          }
                          const rect = event.currentTarget.getBoundingClientRect()
                          setDesktopWorkspaceActions({ path, sessionPath: sessionTarget, x: rect.left, y: rect.bottom + 4 })
                        }}
                        className={`mr-1 ${ROW_ACTION} ${mobileLongPressActions ? 'hidden' : rowActionsReveal('')}`}
                        aria-haspopup="menu"
                        aria-label={`Actions for ${sourceLabel}`}
                      >
                        <MoreHorizontal size={12} aria-hidden="true" />
                      </button>
                    }
                  />
                  <TooltipContent>Workspace actions</TooltipContent>
                </Tooltip>
              )}
            </div>

            <Collapsible open={sourceIsExpanded || sourceHasRunningSession} motion="input">
              {/* One level: every checkout's sessions hang off a single
                  guide under the chevron (the tree's one indent), status
                  marks under the folder. Expanding and collapsing fold the rows (height motion). */}
              <div className="mr-1.5 border-l border-(--color-border-subtle) pb-1 pl-1" style={{ marginLeft: TREE_INDENT_PX }}>
                {checkouts.selected && sourceIsExpanded && (
                  // The active filter, named where its sessions are, with
                  // a one-step way back to every checkout.
                  <FilterStrip
                    name={selectedWorktree?.name ?? 'Main workspace'}
                    showAllLabel={`Show all worktrees in ${sourceLabel}`}
                    onShowAll={() => selectCheckout(path, null)}
                  />
                )}
                <WorkspaceSessionList
                  path={checkouts.listPaths[0]}
                  paths={checkouts.listPaths}
                  // Tags only help while several checkouts share the list.
                  checkoutNames={checkouts.selected ? undefined : checkouts.worktreeNames}
                  currentSessionId={currentSessionId}
                  runningSessions={sourceRunningSessions}
                  collapsed={!sourceIsExpanded}
                  showDetails={showDetails}
                  draftActive={draftWorkspace !== null && checkouts.listPaths.includes(draftWorkspace)}
                  mobileLongPressActions={mobileLongPressActions}
                  editingSessionId={editingSessionId}
                  {...sessionRowHandlers}
                />
              </div>
            </Collapsible>
          </div>
        )
  }

  return (
    // On the page, while it settles, the tree is not laid out at all: its
    // placeholder sits above the sections (Sidebar), so their arrival moves
    // nothing already on screen.
    <div data-sidebar-tree="" data-settling={settling ? '' : undefined} className={cn('flex flex-1 flex-col pb-2', settling && 'hidden')}>
      {workspaceTreeFailed && workspaceTree.length === 0 && (
        <LoadError
          message="Couldn't load workspaces."
          retrying={workspaceTreeRetrying}
          onRetry={() => { void refetchWorkspaceTree() }}
          className="mx-1.5 my-1"
        />
      )}

      {!workspaceTreePending && !workspaceTreeFailed && visibleWorkspaces.length === 0 && (
        <EmptyState
          compact
          icon={FolderPlus}
          title="No workspaces yet"
          body="A workspace is a folder the agent works in."
          className="px-3 py-3"
          action={(
            <Button type="button" size="sm" onClick={() => { onOpenWorkspace() }}>
              Open workspace…
            </Button>
          )}
        />
      )}

      {!noChatsOnPhone && workspaceSections(listedWorkspaces, workspaceGroups, workspaceByPath, isChatPath).map((section) =>
        section.group === undefined ? (
          <Fragment key={section.key}>{section.paths.map((path) => renderWorkspace(path))}</Fragment>
        ) : (
          <WorkspaceGroupSection
            key={section.key}
            name={section.name}
            dot={section.group ? groupColor(section.group) : undefined}
            count={section.paths.length}
            open={!collapsedGroups.includes(section.key)}
            onToggle={() => toggleGroupCollapsed(section.key)}
            page={page}
          >
            {section.paths.map((path) => renderWorkspace(path, false, section.group?.id ?? null))}
          </WorkspaceGroupSection>
        ),
      )}

      {!noChatsOnPhone && olderWorkspaces.length > 0 && (
        <FoldedWorkspaces id="sidebar-older-workspaces" label={olderLabel} open={olderOpen} onToggle={() => setOlderOpen(!olderOpen)} page={page} divider>
          {olderWorkspaces.map((path) => renderWorkspace(path, true))}
        </FoldedWorkspaces>
      )}

      {!noChatsOnPhone && missingWorkspaces.length > 0 && (
        <FoldedWorkspaces
          id="sidebar-missing-folders"
          label={missingLabel}
          open={missingOpen}
          onToggle={() => setMissingOpen(!missingOpen)}
          page={page}
          divider={olderWorkspaces.length === 0}
          data-sidebar-missing-folders=""
        >
          {missingWorkspaces.map((path) => renderWorkspace(path, true))}
        </FoldedWorkspaces>
      )}

      {noChatsOnPhone && (page ? (
        // First run: one line, no button. The floating New session button
        // is the way in, and nothing else on the page has a row yet.
        <p data-sessions-empty="" className="mx-4 mt-4 text-sm text-(--color-text-muted)">
          No sessions yet. Use the button below to start one.
        </p>
      ) : (
        <EmptyState
          compact
          icon={MessageCircle}
          title="No sessions yet"
          body="Start one and it shows here."
          className="px-3 py-3"
          action={(
            <Button type="button" size="sm" onClick={() => { newSessionIn(chatWorkspace?.path ?? sourceWorkspaces[0]) }}>
              Start a session
            </Button>
          )}
        />
      ))}

      {workspaceTreePending && !page && <TreeSkeleton hold />}
    </div>
  )
}

/**
 * The first load's placeholder: what the tree will be (a workspace's row, its
 * sessions under the guide), not "No workspaces yet" or loose bars. The
 * sidebar shows it inside the tree while the tree loads. The phone's Sessions
 * page shows it under its header, held while the page settles and, by
 * index.css, until every group's chats are in too.
 */
export function TreeSkeleton({ hold }: { hold: boolean }) {
  return (
    <div role="status" aria-label="Loading workspaces" className="oa-fade-in-late" data-sidebar-tree-loading="" data-hold={hold ? '' : undefined}>
      {SKELETON_WORKSPACES.map(({ name, sessions }) => (
        <div key={name} aria-hidden="true">
          <div className="mx-1.5 flex h-(--spacing-list-row) items-center gap-1.5 pl-1.5">
            <Skeleton className="size-3 shrink-0" />
            <Skeleton className={`h-3 ${name}`} />
          </div>
          <div className="mr-1.5 border-l border-(--color-border-subtle) pb-1 pl-1" style={{ marginLeft: TREE_INDENT_PX }}>
            {sessions.map((width) => (
              <div key={width} className="flex h-(--spacing-list-row) items-center gap-1.5 px-1.5">
                <span className="flex size-3 shrink-0 items-center justify-center"><Skeleton className="size-1.5 rounded-full" /></span>
                <Skeleton className={`h-2.5 ${width}`} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** A workspace's chevron: it turns when the person folds the row, and simply
 * points the new way when data does (the chat's workspace opening on load). */
function FoldChevron({ open }: { open: boolean }) {
  const moves = useRecentInput()
  return <ChevronRight size={12} className={cn('shrink-0', moves && 'transition-transform duration-(--motion-fast)', open && 'rotate-90')} aria-hidden="true" />
}

/**
 * A filter on the list, named where its rows are, with a one-step way back:
 * the workspace group above the tree, a worktree atop its repository's list.
 */
function FilterStrip({ name, prefix, dot, showAllLabel, onShowAll, className, ...data }: {
  name: string
  /** Words before the name ("Group: "). */
  prefix?: string
  /** The group's colour, as its dot. */
  dot?: string
  /** The accessible name of Show all: what it shows. */
  showAllLabel: string
  onShowAll: () => void
  className?: string
} & { [key: `data-${string}`]: string }): ReactNode {
  return (
    <div className={cn('flex h-6 items-center gap-1.5 px-1.5 text-meta text-(--color-text-subtle) pointer-coarse:h-9', className)} {...data}>
      {dot && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: dot }} aria-hidden="true" />}
      <span className="min-w-0 flex-1 truncate">
        {prefix}<span className="font-mono text-(--color-text-2)">{name}</span>
      </span>
      <button type="button" onClick={onShowAll} className={ROW_TEXT_ACTION} aria-label={showAllLabel}>
        Show all
      </button>
    </div>
  )
}

/** The fold key of a workspace group's section (``collapsedGroups``); ``null`` for "Other". */
export function workspaceGroupFoldKey(groupId: string | null): string {
  return `workspace-group:${groupId ?? 'other'}`
}

type WorkspaceSection =
  | { key: string; group: undefined; name: null; paths: string[] }
  | { key: string; group: WorkspaceGroup | null; name: string; paths: string[] }

/**
 * The tree's sections: Chat on its own, then one per workspace group in the
 * groups' order (a workspace in several sits under the first), then "Other"
 * for the rest. Without groups, one section with no heading. Empty sections
 * are left out.
 */
export function workspaceSections(
  paths: readonly string[],
  groups: readonly WorkspaceGroup[],
  byPath: ReadonlyMap<string, { group_ids?: string[] }>,
  isChatPath: (path: string) => boolean,
): WorkspaceSection[] {
  if (groups.length === 0) return [{ key: 'all', group: undefined, name: null, paths: [...paths] }]
  const chat = paths.filter(isChatPath)
  const rest = paths.filter((path) => !isChatPath(path))
  const firstGroup = (path: string) => groups.find((group) => (byPath.get(path)?.group_ids ?? []).includes(group.id)) ?? null
  const sections: WorkspaceSection[] = chat.length ? [{ key: 'chat', group: undefined, name: null, paths: chat }] : []
  for (const group of groups) {
    const members = rest.filter((path) => firstGroup(path)?.id === group.id)
    if (members.length) sections.push({ key: workspaceGroupFoldKey(group.id), group, name: group.name, paths: members })
  }
  const other = rest.filter((path) => firstGroup(path) === null)
  if (other.length) sections.push({ key: workspaceGroupFoldKey(null), group: null, name: 'Other', paths: other })
  return sections
}

/**
 * A workspace group's section: a heading with its dot, name and count that
 * folds the workspaces under it (remembered on the device). On the phone's
 * page the heading sits above the group cards, at the page's heading step.
 */
function WorkspaceGroupSection({ name, dot, count, open, onToggle, page, children }: {
  name: string
  dot?: string
  count: number
  open: boolean
  onToggle: () => void
  page: boolean
  children: ReactNode
}) {
  return (
    <section aria-label={`${name}, ${count} ${count === 1 ? 'workspace' : 'workspaces'}`} data-workspace-group-section={name} className={page ? 'mt-4' : 'mt-2'}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className={cn(
          'mx-1.5 flex h-(--spacing-list-row) w-[calc(100%-0.75rem)] items-center gap-1.5 rounded-control px-1.5 text-left font-semibold',
          // On the page a workspace is itself a heading (muted), so its
          // group reads a step above it, in ink.
          page ? 'text-sm text-(--color-text)' : 'text-meta text-(--color-text-muted)',
          listRowSurface(),
        )}
      >
        <FoldChevron open={open} />
        {dot && <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: dot }} aria-hidden="true" />}
        <span className="min-w-0 truncate">{name}</span>
        <span className="font-normal tabular-nums">{count}</span>
      </button>
      <Collapsible open={open}>{children}</Collapsible>
    </section>
  )
}

/**
 * One muted row at the list's end ("N older workspaces", "N missing
 * folders", a card on the page) that unfolds to the workspaces it holds.
 * ``divider`` draws the rule above it in the sidebar, once for the folds.
 */
function FoldedWorkspaces({ id, label, open, onToggle, page, divider, children, ...data }: {
  id: string
  label: string
  open: boolean
  onToggle: () => void
  page: boolean
  divider: boolean
  children: ReactNode
} & { [key: `data-${string}`]: string }) {
  return (
    <div className={page ? 'mt-3' : 'mt-1'} {...data}>
      {!page && divider && <div aria-hidden="true" className="mx-3 mb-1 border-t border-(--color-border-subtle)" />}
      <div className={page ? 'mx-1.5 overflow-hidden rounded-surface bg-(--bg-card) p-0.5' : 'mx-1.5'}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={id}
          className={cn('flex h-(--spacing-list-row) w-full items-center gap-1.5 rounded-control pl-1.5 pr-1.5 text-left text-xs text-(--color-text-muted)', listRowSurface())}
        >
          <FoldChevron open={open} />
          <span className="min-w-0 flex-1 truncate">{label}</span>
        </button>
      </div>
      <Collapsible open={open}>
        <div id={id}>{children}</div>
      </Collapsible>
    </div>
  )
}
