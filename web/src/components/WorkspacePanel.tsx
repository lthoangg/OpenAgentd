/**
 * WorkspacePanel — the review dock.
 *
 * One editor-style tab strip (Git's Changes and History, file previews, full-height diffs,
 * commits, web previews, terminals, the session's Plan and Goal, and on
 * desktop the agent Tasks, `/btw` side questions, and Schedule views) over
 * its content; a terminal is a tab like any other. Desktop geometry is the remembered width (StageLayout) beside the shell's center
 * region (measured by ``useDockFrame`` from ``centerRef``) in ``side`` mode, or the whole
 * center in ``overlay`` mode (maximized, or a window too narrow for a
 * side-by-side split; then it leaves the composer uncovered unless
 * maximized). Mobile keeps the fixed full-screen sheet with one strip.
 *
 * A phone (touch and narrow, ``useIsPhone``) draws it as a page pushed over
 * the chat: it covers the whole screen under its own navigation bar (‹ Chat,
 * "Review", and the "+" that opens a view or tool), slides in from the right
 * over its full width and follows the edge swipe that closes it. A narrow
 * mouse window and a tablet keep the sheet under the app header.
 *
 * Tab state lives in ``useDockTabs`` (remembered per session), the frame (open,
 * close, width, motion) in ``useDockFrame``, the shared queries in
 * ``useDockQueries``, and Git write actions in ``useGitActions``; this
 * component puts the tab strip and its content together.
 *
 * Once opened, the shell keeps the dock mounted: closing it (``open``
 * false) tweens it shut and then parks it hidden and inert, so its tabs,
 * the last active tab, preview pages and their unsent comments, and scroll
 * positions are all there when it reopens. Queries pause while it is closed.
 */
// Not compiled: the React Compiler skipped WorkspacePanel (a ref written in
// render) before its split; compiling it is a change of its own to verify.
'use no memo'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { useWorkspaceHasGit } from '@/queries/useChatWorkspace'
import { useSideQuestions } from '@/queries/useSideQuestionsQuery'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { useIsPhone } from '@/hooks/use-is-phone'
import {
  PanelResizeHandle,
  ResizableAside,
} from '@/components/ResizableAside'
import { focusQuietly } from '@/lib/focus/quiet'
import { usePlatform } from '@/hooks/use-platform'
import { stageCanvasGapClass, stagePanelClass } from '@/components/stage/StageLayout'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useUIStore } from '@/stores/useUIStore'
import { useGoalControls, useSessionGoalQuery } from '@/queries/useSessionGoalQuery'
import type { SessionPlan, TodoItem, WorkspaceFileInfo } from '@/api/types'
import { type PreviewTarget, lastPreviewUrl, previewsAvailable } from '@/api/preview'
import {
  type ChangedFileInfo,
} from './WorkspacePanel/diff-helpers'

import { FilePreviewSubPanel } from './WorkspacePanel/FilePreviewSubPanel'
import { TasksTabView } from './WorkspacePanel/TasksTabView'
import { SideQuestionsTabView } from './WorkspacePanel/SideQuestionsTabView'
import type { DesignFeedback } from '@/lib/design-feedback'
import type { PlanCommentsBlock, PlanCommentsHandoff } from './PlanReview/plan-comments-block'
import { DockTabBar } from './WorkspacePanel/DockTabBar'
import { PhoneReviewBar } from './WorkspacePanel/PhoneReviewBar'
import { useDockFrame } from './WorkspacePanel/useDockFrame'
import { revealTab } from './WorkspacePanel/reveal-tab'
import { useDockOpenFocus } from './WorkspacePanel/useDockOpenFocus'
import { useDockQueries } from './WorkspacePanel/useDockQueries'
import { DockPreviewPages, usePreviewListeners } from './WorkspacePanel/DockPreviewPages'
import { ChangesTabView } from './WorkspacePanel/ChangesTabView'
import { HistoryTabView } from './WorkspacePanel/HistoryTabView'
import { DockLauncher, dockOpenItems } from './WorkspacePanel/DockLauncher'
import { DockActionMenus, type CommitActionTarget } from './WorkspacePanel/DockActionMenus'
import { CloseTerminalDialog } from './WorkspacePanel/CloseTerminalDialog'
import { useGitActions } from './WorkspacePanel/useGitActions'
import { useDockTabs } from './WorkspacePanel/useDockTabs'
import {
  type AttachmentTabRequest,
  type TerminalRunRequest,
  type DiffTabRequest,
  type DockTab,
  type DockView,
  type DockViewRequest,
  type PreviewTabRequest,
  BTW_TAB,
  RESULT_TAB,
  PLAN_TAB,
  HISTORY_TAB_ID,
  SCHEDULE_TAB,
  USAGE_TAB,
  TASKS_TAB,
  basename,
  fileTabId,
  resolveFileTabInfo,
} from './WorkspacePanel/dock-tabs'
import type { DockRequestSlot } from './WorkspacePanel/dock-requests-state'
import { usePluginDockPanels } from './WorkspacePanel/usePluginDockPanels'
import { AttachmentTabView, CommandTabView, CommitTabView, DiffTabView, ResultTabView, PlanTabView, SchedulerDockView, TerminalSubPanel, UsageDockView } from './WorkspacePanel/lazy-tab-views'

const EMPTY_TODOS: TodoItem[] = []
/** Tabs the strip's More actions Refresh reloads: the ones read from the workspace's files and Git. */
const REFRESHABLE_TABS: ReadonlySet<DockTab['type']> = new Set(['review', 'history', 'file', 'diff'])
/** Dev server a new preview tab opens when the workspace has no last URL. */
const DEFAULT_PREVIEW_URL = 'http://localhost:5173'
/** Stable empty ref: with no center element the width falls back to the viewport. */
const NO_CENTER: React.RefObject<HTMLElement | null> = { current: null }

export function WorkspacePanel({
  workspace,
  open,
  mobile = false,
  centerRef = NO_CENTER,
  centerWidth,
  selectedFilePath = null,
  selectedFileOpenKey = 0,
  terminalOpenKey = 0,
  terminalRunRequest = null,
  viewRequest = null,
  diffRequest = null,
  previewRequest = null,
  attachmentRequest = null,
  launcherFocusKey = 0,
  onRequestHandled,
  onActiveViewChange,
  todos = EMPTY_TODOS,
  sessionId = null,
  plan = null,
  onClearPlan,
  onFileSelect,
  onAddComment,
  onSendPreviewComments,
  onSendPlanComments,
  onPostPlanComments,
  chatWorkspace = false,
  onRequestClose,
  slideIn = false,
  coverLead,
}: {
  workspace: string
  open: boolean
  /**
   * Mounted by the show toggle (not open from the start): slide in from 0
   * like a later open, instead of appearing at full width.
   */
  slideIn?: boolean
  mobile?: boolean
  /**
   * The chat + dock region. The dock measures it itself, so the shell does
   * not re-render on every width change. Without it, the viewport is used.
   */
  centerRef?: React.RefObject<HTMLElement | null>
  /** Explicit center width; overrides the measurement (tests, fixed hosts). */
  centerWidth?: number
  selectedFilePath?: string | null
  selectedFileOpenKey?: number
  terminalOpenKey?: number
  /** Shell request to run a shell code block's command in a terminal. */
  terminalRunRequest?: TerminalRunRequest | null
  /** Shell request to open (or focus) the Tasks / Schedule / Plan tab. */
  viewRequest?: DockViewRequest | null
  /** Shell request to open (or focus) a diff tab. */
  diffRequest?: DiffTabRequest | null
  /** Shell request to open (or focus) a web preview tab. */
  previewRequest?: PreviewTabRequest | null
  /** Shell request to open (or focus) a message attachment's tab. */
  attachmentRequest?: AttachmentTabRequest | null
  /**
   * Grows when the user opens the panel (⌘D, the header button): if it opens
   * empty, the launcher's first row takes focus.
   */
  launcherFocusKey?: number
  /**
   * The dock took a shell request above up (its slot and key). The shell
   * stops offering it, so a dock that mounts later does not replay it
   * (``dock-requests-state``).
   */
  onRequestHandled?: (slot: DockRequestSlot, key: number) => void
  /** Reports the focused view tab (``null`` for other tabs or on unmount). */
  onActiveViewChange?: (view: DockView | null) => void
  /** Agent task list for the Tasks tab. */
  todos?: TodoItem[]
  sessionId?: string | null
  /** The session plan: the Plan tab, and a row above the Tasks tab's list. */
  plan?: SessionPlan | null
  onClearPlan?: () => void
  onFileSelect?: (file: WorkspaceFileInfo | null) => void
  onAddComment?: (path: string, startLine: number, endLine: number) => void
  /** Adds a preview's design comments to the composer as a chip. */
  onSendPreviewComments?: (feedback: DesignFeedback) => void
  /** Moves the plan review's comments to the composer as a chip (Plan tab: Reply in chat). */
  onSendPlanComments?: (handoff: PlanCommentsHandoff) => void
  /** A phone's Send in the Plan tab: posts the comments without leaving it. */
  onPostPlanComments?: (block: PlanCommentsBlock) => Promise<boolean>
  /**
   * True when ``workspace`` is the chat root (see ``useChatWorkspace``).
   * Chat workspaces are not repositories: the Git tabs are hidden and their
   * git queries stay disabled so opening the dock on ``~`` neither probes a
   * home-sized repo nor offers whole-home discard/revert actions.
   */
  chatWorkspace?: boolean
  /** Closes the dock: ⌘W on the empty launcher. */
  onRequestClose?: () => void
  /**
   * The chat header's lead: while the canvas covers the chat, its strip is
   * the one header and carries it, with a Hide canvas button (DockTabBar).
   */
  coverLead?: React.ReactNode
}) {
  const prefersReducedMotion = useReducedMotion()
  const platform = usePlatform()
  const { os, isTauri } = platform
  // Windows: the window's caption buttons sit at the top right, over the
  // canvas's tab strip while it is a panel of its own (``hasWindowCaption``,
  // spelled out: many tests stand in for the platform module with fields only).
  const captionInset = platform.os === 'windows' && platform.isTauri && !platform.isFullscreen
  // A phone is touch and narrow: its Review panel is a page over the chat. A
  // narrow mouse window (``mobile`` without touch) keeps the drawer.
  const phone = useIsPhone() && mobile
  // Each preview tab's listener, closed with the last tab using it (DockPreviewPages.tsx).
  const { handlePreviewId, handleTabClosed } = usePreviewListeners()
  // Where you are decides: Chat and a folder without Git have no Changes
  // view. Until the workspace tree says which this is, the view is offered as
  // usual but git is not probed.
  const workspaceGit = useWorkspaceHasGit(workspace)
  const noGit = chatWorkspace || workspaceGit === false
  const gitKnown = !chatWorkspace && workspaceGit === true
  // A plan chat's Result tab: there while the session has a goal.
  const { data: goalData } = useSessionGoalQuery(sessionId)
  const goal = goalData?.goal ?? null
  const hasGoal = goal !== null && goal.status !== 'cleared'
  // Tab state comes first: the Git queries below are gated on the active tab.
  const {
    state: strip,
    visibleTabs,
    activeTab,
    activeTabId,
    terminalMetas,
    openTab,
    openFileTab,
    openDiffTab,
    openCommitTab,
    openPreviewTab,
    openGitTab,
    openHistoryTab,
    openTerminal,
    activate,
    keep,
    moveWithin,
    closeTab,
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    confirmCloseOpen,
    confirmCloseTitles,
    confirmCloseTab,
    cancelCloseTab,
  } = useDockTabs({
    workspace,
    sessionId,
    open,
    noGit,
    hasPlan: plan !== null && plan !== undefined,
    hasResult: hasGoal,
    onFileSelect,
    terminalOpenKey,
    terminalRunRequest,
    viewRequest,
    onActiveViewChange,
    diffRequest,
    previewRequest,
    attachmentRequest,
    onRequestHandled,
    onTabClosed: handleTabClosed,
    focusTab: (id) => requestAnimationFrame(() => {
      const button = tabButtonRefs.current.get(id)
      if (button) focusQuietly(button)
    }),
    onCloseDock: onRequestClose,
  })
  const [mobileFileActions, setMobileFileActions] = useState<ChangedFileInfo | null>(null)
  const [mobileCommitActions, setMobileCommitActions] = useState<CommitActionTarget | null>(null)
  const [desktopCommitActions, setDesktopCommitActions] = useState<(CommitActionTarget & { x: number; y: number }) | null>(null)
  const [desktopFileActions, setDesktopFileActions] = useState<{ file: ChangedFileInfo; x: number; y: number } | null>(null)
  const tabButtonRefs = useRef(new Map<string, HTMLButtonElement>())
  const handledFileOpenKeyRef = useRef(-1)
  // How the dock opens, closes, parks, sizes and slides (useDockFrame.ts).
  const {
    parked,
    settleToggle,
    dockMaximized,
    overlay,
    besideGap,
    dockResize,
    dockMotion,
    maximizeState,
    stageSlide,
  } = useDockFrame({ open, mobile, phone, slideIn, centerRef, centerWidth, prefersReducedMotion })
  // Where focus lands as the dock covers the chat or opens empty (useDockOpenFocus.ts).
  useDockOpenFocus({
    open,
    overlay,
    activeTabId,
    tabButtonRefs,
    tabCount: visibleTabs.length,
    launcherFocusKey,
    onLauncherFocusHandled: (key) => onRequestHandled?.('launcherFocus', key),
  })

  // ── Server state ──────────────────────────────────────────────────────────
  // The commit history loads only while its tab is on show.
  const historyShown = activeTabId === HISTORY_TAB_ID
  const {
    files,
    changes,
    refreshChanges,
    workspaceStatus,
    changedFiles,
    changedPaths,
    filesByPath,
    gitState,
    gitHistory,
    commits,
    handleRefresh,
  } = useDockQueries({ workspace, open, gitKnown, noGit, historyShown })

  const isLatestCommit = useMemo(() => {
    const activeSha = mobileCommitActions?.sha ?? desktopCommitActions?.sha
    if (!activeSha || commits.length === 0) return false
    return activeSha === commits[0].sha
  }, [mobileCommitActions, desktopCommitActions, commits])

  // ── Tabs ───────────────────────────────────────────────────────────────────
  // Files, diffs and commits opened from a list or a link are previews: the
  // next one replaces them until they are kept (double-click, Keep Open).
  /** Open a changed path, synthesising file info when the listing lacks it. */
  const openChangedFile = useCallback((path: string) => {
    const file = filesByPath.get(path) ?? { path, name: basename(path), size: 0, mtime: 0, mime: 'text/plain' }
    openFileTab(file, { preview: true })
  }, [filesByPath, openFileTab])
  const isListedFile = useCallback((path: string) => filesByPath.has(path), [filesByPath])
  const openDiffPreview = useCallback((file: ChangedFileInfo) => openDiffTab(file, { preview: true }), [openDiffTab])
  const openCommitPreview = useCallback((commit: Parameters<typeof openCommitTab>[0]) => openCommitTab(commit, { preview: true }), [openCommitTab])

  const openCommitTabBySha = (sha: string) => {
    const commit = commits.find((item) => item.sha === sha)
    if (commit) openCommitPreview(commit)
  }

  const canPreview = previewsAvailable()
  const openNewPreview = useCallback(() => {
    openPreviewTab({ kind: 'url', url: lastPreviewUrl(workspace) ?? DEFAULT_PREVIEW_URL })
  }, [openPreviewTab, workspace])
  const openFilePreview = useCallback((path: string) => {
    openPreviewTab({ kind: 'file', path })
  }, [openPreviewTab])
  const openPreviewTarget = useCallback((target: PreviewTarget) => openPreviewTab(target), [openPreviewTab])
  const openQuickOpen = () => useUIStore.getState().openQuickOpen('')
  const goalControls = useGoalControls(sessionId)
  const openResult = sessionId ? () => openTab(RESULT_TAB) : undefined
  // Empty things take no room: the launcher and the "+" menu list Result and
  // Side questions once the session has one (the palette opens either before).
  const sideQuestions = useSideQuestions(sessionId, { countEnabled: open && !mobile, listEnabled: false })
  const hasSideQuestions = sideQuestions.total > 0 || sideQuestions.live !== null
  // The tab strip's "+" menu: every view and tool this dock can open, so one
  // is a tap away while other tabs are open. Tasks and side questions open
  // above the chat on phones, so only desktop lists them here; the plan and
  // the goal open here everywhere.
  const openIds = new Set(visibleTabs.map((tab) => tab.id))
  const pluginDock = usePluginDockPanels(Boolean(workspace), openTab)
  const openItems = dockOpenItems(os, {
    onOpenChanges: noGit ? undefined : () => openGitTab(),
    onOpenHistory: noGit ? undefined : () => openHistoryTab(),
    onOpenResult: openResult && hasGoal ? openResult : undefined,
    onOpenPlan: plan ? () => openTab(PLAN_TAB) : undefined,
    onOpenTasks: mobile ? undefined : () => openTab(TASKS_TAB),
    onOpenSideQuestions: mobile || !sessionId || !hasSideQuestions ? undefined : () => openTab(BTW_TAB),
    onOpenSchedule: () => openTab(SCHEDULE_TAB),
    onOpenUsage: () => openTab(USAGE_TAB),
    onOpenTerminal: () => openTerminal(),
    onOpenPreview: canPreview ? openNewPreview : undefined,
    onOpenFile: openQuickOpen,
    pluginPanels: pluginDock.items(),
  }, openIds, { review: changedFiles.length }, { toolsFirst: noGit })

  useEffect(() => {
    if (handledFileOpenKeyRef.current === selectedFileOpenKey) return
    if (!selectedFilePath) return
    if (files.data?.files == null) return
    const file = files.data.files.find((item) => item.path === selectedFilePath)
    if (file) {
      handledFileOpenKeyRef.current = selectedFileOpenKey
      openFileTab(file, { preview: true })
    }
  }, [files.data?.files, openFileTab, selectedFileOpenKey, selectedFilePath])

  useEffect(() => {
    revealTab(tabButtonRefs.current.get(activeTabId))
  }, [activeTabId, visibleTabs.length])

  // ── Git actions ───────────────────────────────────────────────────────────
  const {
    gitActionPending,
    handleUndoCommit,
    handleRevertCommit,
    discardTarget,
    setDiscardTarget,
    handleConfirmDiscard,
  } = useGitActions({
    workspace,
    onCommitChanged: () => {
      setMobileCommitActions(null)
      setDesktopCommitActions(null)
      void gitHistory.refetch()
      refreshChanges()
      void files.refetch()
    },
    onWorkingTreeChanged: () => {
      refreshChanges()
      void files.refetch()
    },
  })

  // The Git tabs: the working tree's changes, and the branch's commits.
  const changesView = (
    <ChangesTabView
      workspace={workspace}
      gitState={gitState}
      mobile={mobile}
      changes={changes}
      files={files}
      changedFiles={changedFiles}
      selectedFilePath={selectedFilePath}
      onRefresh={handleRefresh}
      setMobileFileActions={setMobileFileActions}
      setDesktopFileActions={setDesktopFileActions}
    />
  )
  const historyView = (
    <HistoryTabView
      workspace={workspace}
      gitState={gitState}
      queriesEnabled={open && gitKnown && historyShown}
      mobile={mobile}
      gitHistory={gitHistory}
      commits={commits}
      status={workspaceStatus.data}
      onRefresh={handleRefresh}
      openCommitTab={openCommitPreview}
      setMobileCommitActions={setMobileCommitActions}
      setDesktopCommitActions={setDesktopCommitActions}
      setMobileFileActions={setMobileFileActions}
      setDesktopFileActions={setDesktopFileActions}
    />
  )

  /** Show in Changes: the Changes list with this file's diff open. */
  const revealInGit = useCallback((path: string) => {
    const store = useGitPanelStore.getState()
    const expanded = store.workspaces[workspace]?.expandedDiffs ?? []
    if (!expanded.includes(path)) store.setExpandedDiffs(workspace, [...expanded, path])
    openGitTab()
  }, [openGitTab, workspace])

  // An edit (a comment on its lines) keeps a preview tab.
  const handleAddComment = useCallback((path: string, startLine: number, endLine: number) => {
    keep(fileTabId(path))
    onAddComment?.(path, startLine, endLine)
  }, [keep, onAddComment])

  const renderContent = (tab: DockTab | undefined) => {
    if (!noGit && tab?.type === 'review') return changesView
    if (!noGit && tab?.type === 'history') return historyView
    switch (tab?.type) {
      case 'file':
        return (
          <FilePreviewSubPanel
            workspace={workspace}
            file={resolveFileTabInfo(tab.file, filesByPath.get(tab.file.path), changedPaths.get(tab.file.path))}
            onAddComment={onAddComment ? handleAddComment : undefined}
            renderHtml={canPreview && !chatWorkspace}
            onOpenFile={openChangedFile}
            isListed={isListedFile}
            listingTruncated={files.data?.truncated === true}
            onRefresh={mobile ? handleRefresh : undefined}
            mobile={mobile}
          />
        )
      case 'diff':
        return <DiffTabView key={tab.id} workspace={workspace} path={tab.path} onOpenFile={openChangedFile} mobile={mobile} />
      case 'commit':
        return <CommitTabView key={tab.id} workspace={workspace} commit={tab.commit} />
      case 'attachment':
        return <AttachmentTabView key={tab.id} item={tab.item} />
      case 'command':
        return <CommandTabView key={tab.id} sessionId={tab.sessionId} number={tab.number} title={tab.title} workspace={workspace} active={open} />
      case 'plugin':
        return pluginDock.view(tab)
      case 'terminal':
        // Mounted only while on show in an open dock: the session lives in
        // the terminal store, and a detached terminal can be closed by the
        // idle reaper.
        return open ? <TerminalSubPanel key={tab.termId} termId={tab.termId} /> : null
      case 'tasks':
        return (
          <TasksTabView
            todos={todos}
            sessionId={sessionId}
            plan={plan}
            onClearPlan={onClearPlan}
            onOpenPlan={() => openTab(PLAN_TAB)}
            goal={goal}
            onOpenGoal={openResult}
            onGoalAction={goalControls}
          />
        )
      case 'plan':
        return (
          <PlanTabView
            plan={plan}
            sessionId={sessionId}
            todos={todos}
            onClearPlan={onClearPlan}
            onOpenFile={openChangedFile}
            onOpenPreview={canPreview ? openFilePreview : undefined}
            workspace={workspace}
            onSendPlanComments={onSendPlanComments}
            onPostPlanComments={onPostPlanComments}
          />
        )
      case 'btw':
        return <SideQuestionsTabView sessionId={sessionId} active={open} />
      case 'result':
        return (
          <ResultTabView
            sessionId={sessionId}
            plan={plan}
            todos={todos}
            onOpenPlan={plan ? () => openTab(PLAN_TAB) : undefined}
            changedFiles={changedFiles.map((file) => file.path)}
            onOpenFile={openChangedFile}
          />
        )
      case 'schedule':
        return <SchedulerDockView contextWorkspace={chatWorkspace ? null : workspace} />
      case 'usage':
        return <UsageDockView />
      case 'preview':
        return null
      default:
        return <DockLauncher items={openItems} phone={phone} />
    }
  }

  // Overlaying a narrow chat, the panel stops above the composer so the
  // message can be written beside the diff; maximized, it covers both.
  const leavesComposer = overlay && !dockMaximized


  return (
    <ResizableAside
      aria-label="Canvas"
      data-edge-drawer={mobile ? 'workspace-panel' : undefined}
      // Desktop sets its width as a style (``instantWidth``): no tween in or out.
      // A narrow mouse window's drawer fades; a phone's page only slides.
      initial={mobile && !phone ? { opacity: 0 } : false}
      exit={mobile && !phone ? { opacity: 0 } : undefined}
      resize={dockResize}
      getMotion={dockMotion}
      onAnimationComplete={settleToggle}
      pinContentWidth
      className={cn(
        // Clip, not hidden: a hidden box still scrolls to show what takes
        // focus, which shifted the body off the edge it rides while sliding.
        'fixed bottom-0 right-0 z-40 min-h-0 w-full overflow-clip',
        // Desktop: a transparent column on the stage; the panel inside it
        // floats (StageLayout). A phone's page is edged by its shadow, as the
        // stack's pages are; the narrow window's drawer by its edge.
        mobile && 'bg-(--bg-page) shadow-(--shadow-depth)',
        mobile && !phone && 'border-l border-(--color-border)',
        besideGap && stageCanvasGapClass,
        // Overlay covers the chat column (kept mounted underneath); side mode
        // is an in-flow sibling at its remembered width. Keyed on
        // `mobile`, not only `md:`: a landscape phone is wider than md but
        // keeps the full-screen mobile dock, clear of side cutouts. The
        // drawer sits under the app header; a phone's page covers the screen.
        mobile
          ? cn('pl-safe pr-safe max-w-none', phone ? 'top-0' : 'mobile-safe-top')
          : cn(
              'h-full md:w-auto md:shadow-none',
              overlay
                ? cn(
                    // Over the whole chat panel, header included: the canvas's
                    // strip takes the header's lead and toggle, so one header row
                    // shows, not the chat's above the canvas's.
                    'md:absolute md:top-0 md:right-0 md:z-20',
                    leavesComposer ? 'md:bottom-(--composer-h) md:h-auto' : 'md:bottom-0',
                  )
                : 'md:relative md:inset-y-auto md:right-auto md:z-auto md:shrink-0',
            ),
        !open && 'pointer-events-none',
        parked && 'invisible',
      )}
    >
      <div
        data-review-dock
        data-dock-parked={parked || undefined}
        // Reduced motion fades it as it shows and hides (index.css).
        data-stage-slide={stageSlide}
        // Lets reading-column tabs (Plan, Side questions) drop their width cap.
        data-dock-maximized={maximizeState === true || undefined}
        inert={parked}
        className={cn('relative flex h-full min-h-0 w-full flex-col', !mobile && stagePanelClass, !mobile && captionInset && '[&_[data-dock-strip]]:pr-34.5')}
        onKeyDown={(event) => {
          // Escape gives the chat back from a maximized panel, unless a shell
          // or a field inside it wants the key.
          if (event.key !== 'Escape' || event.defaultPrevented || maximizeState !== true) return
          if ((event.target as Element).closest('.xterm, input, textarea, [contenteditable="true"]')) return
          event.preventDefault()
          useLayoutStore.getState().setDockMaximized(false)
        }}
      >
        {!mobile && !overlay && open && <PanelResizeHandle edge="left" />}
        <PhoneReviewBar
          phone={phone}
          items={phone ? openItems : []}
          stripShown={visibleTabs.length > 0}
          onRequestClose={onRequestClose}
        />
        <div data-dock-canvas="" data-focus-region="dock" className="relative flex min-h-0 flex-1 flex-col">
          {/* A phone's "+" is in the page's navigation bar, and its empty page has
              no tabs to strip: the launcher starts right under the bar. */}
          {!(phone && visibleTabs.length === 0) && (
            <DockTabBar
              tabs={visibleTabs}
              activeTabId={activeTabId}
              previewTabId={strip.preview}
              workspace={workspace}
              terminalMetas={terminalMetas}
              mobile={mobile}
              os={os}
              registerTabRef={(id, node) => {
                if (node) tabButtonRefs.current.set(id, node)
                else tabButtonRefs.current.delete(id)
              }}
              onActivate={activate}
              onClose={closeTab}
              onCloseOthers={closeOtherTabs}
              onCloseToRight={closeTabsToRight}
              onCloseAll={closeAllTabs}
              onMove={moveWithin}
              onKeep={keep}
              onRevealInGit={noGit ? undefined : revealInGit}
              onRefresh={!mobile && activeTab && REFRESHABLE_TABS.has(activeTab.type) ? handleRefresh : undefined}
              openItems={phone ? [] : openItems}
              // ⌘1–⌘9 pick from the strip, and only the desktop app receives them.
              numberKeys={isTauri}
              maximized={maximizeState}
              onToggleMaximized={() => useLayoutStore.getState().toggleDockMaximized()}
              lead={mobile ? undefined : coverLead}
              onHideCanvas={mobile ? undefined : onRequestClose}
              covering={!mobile && overlay}
            />
          )}
          <div data-dock-body="" className="relative min-h-0 flex-1 overflow-hidden">
            {renderContent(activeTab)}
          </div>
          <DockPreviewPages
            workspace={workspace}
            open={open}
            tabs={visibleTabs}
            activeTabId={activeTabId}
            onPreviewId={handlePreviewId}
            onSendComments={onSendPreviewComments}
            onOpenTarget={openPreviewTarget}
            onRequestClose={closeTab}
          />
        </div>
        <CloseTerminalDialog
          open={confirmCloseOpen}
          title={confirmCloseTitles.length > 0 ? confirmCloseTitles.join(', ') : 'This terminal'}
          count={confirmCloseTitles.length}
          onConfirm={confirmCloseTab}
          onCancel={cancelCloseTab}
        />
        <DockActionMenus
          workspace={workspace}
          mobileFileActions={mobileFileActions}
          setMobileFileActions={setMobileFileActions}
          desktopFileActions={desktopFileActions}
          setDesktopFileActions={setDesktopFileActions}
          mobileCommitActions={mobileCommitActions}
          setMobileCommitActions={setMobileCommitActions}
          desktopCommitActions={desktopCommitActions}
          setDesktopCommitActions={setDesktopCommitActions}
          isLatestCommit={isLatestCommit}
          gitActionPending={gitActionPending}
          hasWorkingDiff={(path) => changedPaths.has(path)}
          onOpenFile={openChangedFile}
          onOpenDiffTab={openDiffPreview}
          onOpenCommitTab={openCommitTabBySha}
          onUndoCommit={handleUndoCommit}
          onRevertCommit={handleRevertCommit}
          discardTarget={discardTarget}
          setDiscardTarget={setDiscardTarget}
          onConfirmDiscard={handleConfirmDiscard}
        />
      </div>
    </ResizableAside>
  )
}
