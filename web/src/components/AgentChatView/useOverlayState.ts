// size-ceiling: 827 — one hook: split it by family of overlays
/**
 * useOverlayState — mobile/desktop panel & drawer state for AgentChatView.
 *
 * Owns every "big surface" toggle in the chat layout: the session
 * sidebar, the workspace panel + detached file viewer, the
 * workspace files panel, todos popover, mobile chat-actions
 * menu, and the mobile edge-swipe drawer controller that ties sidebar /
 * actions / workspace-panel together as a single-open-at-a-time group.
 *
 * ── Mobile single-overlay rule ──────────────────────────────────────────
 *
 * On mobile every large surface — the session sidebar, chat-actions menu,
 * workspace panel, session settings (agent capabilities), the
 * scheduler, todos, the files panel and the command palette
 * — is a full-screen or near-full-screen overlay. Having two open at once
 * is always a layering bug, so opening any one closes all the others.
 *
 * ``useUIStore`` already enforces this *among* scheduler / capabilities /
 * palette, and ``useEdgeSwipe`` enforces it among the drawers — but the
 * two islands plus todos / files panel never coordinated across each
 * other. ``closeOtherMobileOverlays`` is the cross-island bridge.
 *
 * Mobile-only: sidebar / chat-actions / workspace-panel are full-screen
 * overlays that shouldn't stack — guarded behind ``isMobile``.
 * Todos / files / capabilities / scheduler / palette are shared surfaces
 * that must not stack on *either* platform, so those run unconditionally.
 *
 * ── Desktop dock views ──────────────────────────────────────────────────
 *
 * On desktop with a workspace, the agent task list and the scheduler open
 * as review-dock tabs instead of the popover / overlay. Every way in (the
 * sidebar's Scheduled section, the command palette, the menu and ⌘ shortcut,
 * a ``/scheduler`` or deep link) goes through the same opener, so scheduled
 * tasks never open as an overlay while a Review panel can: the overlay is
 * only for a window with no workspace. The request mirrors
 * the terminal pattern: a keyed request plus a parent-owned "handled" ref, so
 * a dock that mounts in response still honours it, and a later ⌘D does not
 * replay it. The dock reports its active view back so a second press of the
 * same shortcut hides the dock (VS Code's panel toggle).
 *
 * Phones with a workspace open the scheduler in the dock sheet as well: it
 * is full-screen either way, and the sheet adds swipe-to-close and the
 * Changes / Files / Terminal tabs. Tasks stay in the popover there, the one
 * surface that leaves the chat visible while the agent works.
 *
 * `/btw` side questions follow Tasks: a dock tab on desktop with a
 * workspace, otherwise the panel above the composer.
 *
 * The session plan opens as a Plan tab on every platform with a workspace
 * (the dock sheet on phones). Desktop brings it forward by itself once per
 * plan review, so the plan the agent submitted is on screen to review.
 *
 * ── Desktop layout ──────────────────────────────────────────────────────
 *
 * The sidebar pushes the chat while it fits beside the chat (and the open
 * Review panel); otherwise, and below ``SIDEBAR_DRAWER_MAX_VIEWPORT`` on a
 * touch tablet, it is a drawer over the content, open only until a click
 * outside, Escape or a pick (``sidebarIsDrawer``). Whether
 * the Review panel is open is remembered per window. Splitting the Review panel
 * and opening a terminal reach the dock as keyed requests, like views.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { listCodingWorkspaceFiles } from '@/api/client'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { openPlanReview } from '@/stores/useAgentStore/question-state'
import { useBtwStore } from '@/stores/useBtwStore'
import { useUIStore } from '@/stores/useUIStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { onOpenWorkspaceFileRequest } from '@/lib/open-file-request'
import { useToastStore } from '@/stores/useToastStore'
import { parseMentionRef, resolveWorkspaceRef, workspaceRelativePath, type FileRef } from '@/utils/file-refs'
import { resolveSidebarCollapsed, sidebarIsDrawer, SIDEBAR_AUTO_EXPAND_MIN_VIEWPORT } from '@/lib/workbench-layout'
import { useViewportAtLeast, useViewportMatches } from '@/hooks/use-viewport-width'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { useEdgeSwipe, type EdgeSwipeHandlers } from '@/hooks/use-edge-swipe'
import { APP_EVENTS } from '@/lib/app-events'
import { registerTerminalRunner } from '@/lib/terminal-run'
import { requestTerminalShow } from '@/stores/useTerminalStore'
import { useTerminalFinishedNotice } from '../Terminal/use-terminal-finished-notice'
import { useBackHandler } from '@/lib/back-button'
import type { WorkspaceFileInfo } from '@/api/types'
import type { AttachmentTabRequest, DiffTabRequest, DockLayoutRequest, DockView, DockViewRequest, PreviewTabRequest, TerminalRunRequest } from '../WorkspacePanel/dock-tabs'
import type { FileLightboxItem } from '../FileLightbox'
import type { PreviewTarget } from '@/api/preview'
import type { ChangedFileStatus } from '../WorkspacePanel/diff-helpers'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { sessionTouchedPaths } from './helpers'
import { overlaysToClose, type MobileOverlay } from './mobileOverlays'

export type { AttachmentTabRequest, DiffTabRequest, DockLayoutRequest, DockView, DockViewRequest, PreviewTabRequest }

/**
 * How long a deep-link request for the scheduler waits for a workspace before
 * settling for the overlay. ``/scheduler`` is a route of its own, so the chat
 * view mounts fresh at ``/`` with no workspace until the bare route restores
 * the last one (a fetch away); asking at once would open the overlay on a
 * desktop that is about to have a Review panel.
 */
export const SCHEDULER_LINK_SETTLE_MS = 1500

/**
 * The Review panel reopens as the window left it once per page load: the
 * first chat view with a workspace takes the remembered state, later mounts
 * (another route, a remount) start from what is on screen.
 */
let dockRestorePending = true

export interface UseOverlayStateArgs {
  isMobile: boolean
  /**
   * A phone's navigation stack (see AgentChatView): Sessions is a screen, not
   * a drawer, so the left edge belongs to the stack's back swipe. While the
   * list is on top (``atSessions``) the chat under it opens nothing.
   */
  phoneStack?: { atSessions: boolean; onBack?: () => void }
  workspace: string | null
  toggleScheduler: () => void
  toggleRunPicker: () => void
  togglePalette: () => void
  toggleQuickOpen: () => void
}

export interface UseOverlayStateResult {
  mobileSidebarOpen: boolean
  setMobileSidebarOpen: Dispatch<SetStateAction<boolean>>
  workspacePanel: null | 'changed' | 'files'
  setWorkspacePanel: Dispatch<SetStateAction<null | 'changed' | 'files'>>
  fileViewer: WorkspaceFileInfo | null
  setFileViewer: Dispatch<SetStateAction<WorkspaceFileInfo | null>>
  fileOpenKey: number
  setFileOpenKey: Dispatch<SetStateAction<number>>
  terminalOpenKey: number
  handledTerminalOpenKeyRef: React.RefObject<number>
  /** Run in terminal: a shell code block's command, for the dock to run. */
  terminalRunRequest: TerminalRunRequest | null
  handledTerminalRunKeyRef: React.RefObject<number>
  dockViewRequest: DockViewRequest | null
  handledDockViewKeyRef: React.RefObject<number>
  dockDiffRequest: DiffTabRequest | null
  handledDockDiffRequestKeyRef: React.RefObject<number>
  dockPreviewRequest: PreviewTabRequest | null
  handledDockPreviewRequestKeyRef: React.RefObject<number>
  dockAttachmentRequest: AttachmentTabRequest | null
  handledDockAttachmentRequestKeyRef: React.RefObject<number>
  /** Split requests for the dock (⌘\, ⌘⇧\). */
  dockLayoutRequest: DockLayoutRequest | null
  handledDockLayoutKeyRef: React.RefObject<number>
  /** Grows when the user opens the Review panel; an empty one focuses its launcher. */
  dockLauncherFocusKey: number
  handledDockLauncherFocusKeyRef: React.RefObject<number>
  /** Dock view tab currently focused in the mounted dock, else ``null``. */
  dockActiveView: DockView | null
  setDockActiveView: Dispatch<SetStateAction<DockView | null>>
  /** True when the agent task list opens as a dock tab (desktop + workspace). */
  dockViewsEnabled: boolean
  /**
   * True when the scheduler opens as a dock tab (any platform + workspace);
   * false only when there is no workspace, and so no Review panel, to open.
   */
  schedulerInDock: boolean
  sidebarCollapsed: boolean
  setSidebarCollapsed: Dispatch<SetStateAction<boolean>>
  /** The desktop window is narrow enough that the sidebar is a drawer. */
  sidebarDrawer: boolean
  sidebarDrawerOpen: boolean
  setSidebarDrawerOpen: Dispatch<SetStateAction<boolean>>
  /** ⌘\: split the Review panel's focused pane right. */
  handleSplitDock: () => void
  /** ⌘⇧\: split it down. */
  handleSplitDockDown: () => void
  openWorkspaceDialogKey: number
  /** Bumped by ⌘⇧F: the sidebar opens its session search. */
  searchSessionsKey: number
  showTodos: boolean

  closeOtherMobileOverlays: (keep: MobileOverlay) => void
  handleWorkspaceFiles: () => void
  /** Opens the dock on its Git tab, or shows the open one (workspace only). */
  handleOpenGit: () => void
  handleSidebarToggle: () => void
  handleOpenWorkspaceDialog: () => void
  handleFileSelect: (file: WorkspaceFileInfo | null) => void
  handleMentionFileOpen: (path: string) => Promise<void>
  /**
   * Open a clicked ``path:line`` from the transcript, at its line. A name or
   * partial path finds its file; several matches open Quick Open to choose.
   */
  handleFileRefOpen: (ref: FileRef) => Promise<void>
  /** Open a clicked file change from reader mode as a full-height diff tab in the dock. */
  handleDiffOpen: (ref: FileRef & { status?: ChangedFileStatus }) => void
  /** Open a web preview tab in the dock (workspace only). */
  /** ``focusOnly`` shows an open tab for ``target`` without navigating it. */
  handleOpenPreview: (target: PreviewTarget, options?: { focusOnly?: boolean }) => void
  /** Open a sent message's attachment as a dock tab (workspace only). */
  handleOpenAttachment: (item: FileLightboxItem) => void
  handleToggleRunPicker: () => void
  handleToggleScheduler: () => void
  handleTogglePalette: () => void
  /** Open Session Settings to pick another model. */
  handleSwitchModel: () => void
  handleToggleQuickOpen: () => void
  handleSetShowTodos: Dispatch<SetStateAction<boolean>>
  /** ⌘T, the header Tasks button, and the palette's Task List command. */
  handleToggleTasks: () => void
  /**
   * Show the session plan: the dock's Plan tab with a workspace, else the
   * Tasks popover, whose plan row opens it as a document.
   */
  handleOpenPlan: () => void
  /**
   * Show the session's `/btw` side questions: the dock's BTW tab on desktop
   * with a workspace, else the panel above the composer. Never hides them.
   */
  handleOpenSideQuestions: (sessionId: string) => void
  /** Show the session goal: the dock's Goal tab (the drawer on phones). */
  handleOpenGoal: () => void
  handleToggleFilesPanel: () => void
  handleOpenTerminal: () => void
  closeAllDrawers: () => void
  openLeftDrawer: () => void
  openRightDrawer: () => void

  edgeSwipeHandlers: EdgeSwipeHandlers
}

export function useOverlayState({
  isMobile,
  phoneStack,
  workspace,
  toggleScheduler,
  toggleRunPicker,
  togglePalette,
  toggleQuickOpen,
}: UseOverlayStateArgs): UseOverlayStateResult {
  const queryClient = useQueryClient()
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [workspacePanel, setWorkspacePanel] = useState<null | 'changed' | 'files'>(null)
  const [fileViewer, setFileViewer] = useState<WorkspaceFileInfo | null>(null)
  const [fileOpenKey, setFileOpenKey] = useState(0)
  // Terminal is available once a workspace is attached.
  const [terminalOpenKey, setTerminalOpenKey] = useState(0)
  const handledTerminalOpenKeyRef = useRef(0)
  const [terminalRunRequest, setTerminalRunRequest] = useState<TerminalRunRequest | null>(null)
  const handledTerminalRunKeyRef = useRef(0)
  const [dockViewRequest, setDockViewRequest] = useState<DockViewRequest | null>(null)
  const handledDockViewKeyRef = useRef(0)
  const [dockDiffRequest, setDockDiffRequest] = useState<DiffTabRequest | null>(null)
  const handledDockDiffRequestKeyRef = useRef(0)
  const [dockPreviewRequest, setDockPreviewRequest] = useState<PreviewTabRequest | null>(null)
  const handledDockPreviewRequestKeyRef = useRef(0)
  const [dockAttachmentRequest, setDockAttachmentRequest] = useState<AttachmentTabRequest | null>(null)
  const handledDockAttachmentRequestKeyRef = useRef(0)
  const [dockLayoutRequest, setDockLayoutRequest] = useState<DockLayoutRequest | null>(null)
  const handledDockLayoutKeyRef = useRef(0)
  const [dockLauncherFocusKey, setDockLauncherFocusKey] = useState(0)
  const handledDockLauncherFocusKeyRef = useRef(0)
  const [dockActiveView, setDockActiveView] = useState<DockView | null>(null)
  const dockViewsEnabled = !isMobile && Boolean(workspace)
  // A phone opens Scheduled tasks as a sheet over whatever is on screen
  // (Sessions has it in its toolbar), never inside the chat's Review panel.
  const schedulerInDock = Boolean(workspace) && !phoneStack
  // Desktop sidebar collapse is persisted in the layout store. Until the user
  // toggles it once, wide windows open with the sidebar expanded.
  const storedSidebarCollapsed = useLayoutStore((s) => s.sidebarCollapsed)
  const wideViewport = useViewportAtLeast(SIDEBAR_AUTO_EXPAND_MIN_VIEWPORT)
  const sidebarCollapsed = resolveSidebarCollapsed(storedSidebarCollapsed, wideViewport)
  const setSidebarCollapsed = useCallback<Dispatch<SetStateAction<boolean>>>((value) => {
    useLayoutStore.getState().setSidebarCollapsed(
      value,
      resolveSidebarCollapsed(useLayoutStore.getState().sidebarCollapsed, wideViewport),
    )
  }, [wideViewport])
  // Too narrow to push (or a touch tablet in portrait): the sidebar covers
  // the content as a drawer, open only until it is dismissed; the collapsed
  // choice above is left alone and comes back once there is room again.
  const touch = useTouchFirst()
  const dockBesideChat = dockViewsEnabled && workspacePanel !== null
  const isDrawerWidth = useCallback(
    (width: number) => sidebarIsDrawer(width, { dockOpen: dockBesideChat, touch }),
    [dockBesideChat, touch],
  )
  // Called on every render: ``isMobile`` flips live when the window crosses
  // the phone breakpoint, and a skipped hook would change the hook order.
  const drawerWidth = useViewportMatches(isDrawerWidth)
  const sidebarDrawer = !isMobile && drawerWidth
  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false)
  useEffect(() => {
    if (!sidebarDrawer) setSidebarDrawerOpen(false)
  }, [sidebarDrawer])
  /** Show the sidebar: open the drawer, or expand the column. */
  const revealSidebar = useCallback(() => {
    if (sidebarDrawer) setSidebarDrawerOpen(true)
    else setSidebarCollapsed(false)
  }, [setSidebarCollapsed, sidebarDrawer])
  const [openWorkspaceDialogKey, setOpenWorkspaceDialogKey] = useState(0)
  const [searchSessionsKey, setSearchSessionsKey] = useState(0)
  const [showTodos, setShowTodos] = useState(false)

  useEffect(() => {
    setFileViewer(null)
  }, [workspace])

  // The Review panel reopens as this window left it (desktop only), once a
  // workspace is there to show; until then nothing is written back.
  const [dockRestored, setDockRestored] = useState(false)
  useEffect(() => {
    if (dockRestored || isMobile || !workspace) return
    setDockRestored(true)
    if (dockRestorePending) {
      dockRestorePending = false
      if (useLayoutStore.getState().dockOpen) setWorkspacePanel((value) => value ?? 'changed')
    }
  }, [dockRestored, isMobile, workspace])
  useEffect(() => {
    if (!isMobile && dockRestored) useLayoutStore.getState().setDockOpen(workspacePanel !== null)
  }, [dockRestored, isMobile, workspacePanel])

  useEffect(() => {
    if (isMobile) {
      useUIStore.getState().closeRunPicker()
    }
  }, [isMobile])

  const closeOtherMobileOverlays = useCallback((keep: MobileOverlay) => {
    const toClose = new Set(overlaysToClose(keep))
    if (isMobile && (toClose.has('sidebar') || toClose.has('workspace-panel'))) {
      setMobileSidebarOpen(false)
      setWorkspacePanel(null)
      setFileViewer(null)
    }
    if (toClose.has('todos')) setShowTodos(false)
    const ui = useUIStore.getState()
    if (toClose.has('scheduler')) ui.closeScheduler()
    if (toClose.has('capabilities')) ui.closeRunPicker()
    if (toClose.has('palette')) {
      ui.closePalette()
      ui.closeQuickOpen()
    }
  }, [isMobile])

  const handleWorkspaceFiles = useCallback(() => {
    if (workspace) {
        if (isMobile) { setMobileSidebarOpen(false); closeOtherMobileOverlays('workspace-panel') }
        if (workspacePanel === null) setDockLauncherFocusKey((key) => key + 1)
        setWorkspacePanel((value) => (value === null ? 'changed' : null))
      } else {
        revealSidebar()
        setOpenWorkspaceDialogKey((value) => value + 1)
      }
  }, [closeOtherMobileOverlays, isMobile, revealSidebar, workspace, workspacePanel])

  const handleSidebarToggle = useCallback(() => {
    // A phone has no sidebar to toggle: its list is the Sessions screen.
    if (phoneStack) {
      phoneStack.onBack?.()
      return
    }
    if (isMobile) {
      setWorkspacePanel(null)
      setFileViewer(null)
      setMobileSidebarOpen((value) => {
        const next = !value
        if (next) closeOtherMobileOverlays('sidebar')
        return next
      })
      return
    }
    if (sidebarDrawer) {
      setSidebarDrawerOpen((value) => !value)
      return
    }
    setSidebarCollapsed((value) => !value)
  }, [closeOtherMobileOverlays, isMobile, phoneStack, setSidebarCollapsed, sidebarDrawer])

  const handleOpenGit = useCallback(() => {
    if (!workspace) return
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    setDockViewRequest((prev) => ({ view: 'review', key: (prev?.key ?? 0) + 1 }))
  }, [closeOtherMobileOverlays, isMobile, workspace])

  const handleOpenWorkspaceDialog = useCallback(() => {
    revealSidebar()
    setOpenWorkspaceDialogKey((value) => value + 1)
  }, [revealSidebar])
  // Desktop: a phone searches from its Sessions screen.
  const handleSearchSessions = useCallback(() => {
    if (isMobile) return
    revealSidebar()
    setSearchSessionsKey((value) => value + 1)
  }, [isMobile, revealSidebar])

  const handleFileSelect = useCallback((file: WorkspaceFileInfo | null) => {
    setFileViewer(file)
  }, [])

  const showFile = useCallback((file: WorkspaceFileInfo) => {
    setFileViewer(file)
    setFileOpenKey((value) => value + 1)
    setWorkspacePanel((value) => value ?? 'files')
  }, [])

  /** The workspace listing, or ``null`` when it cannot be fetched. */
  const listWorkspaceFiles = useCallback(async (): Promise<WorkspaceFileInfo[] | null> => {
    if (!workspace) return null
    try {
      const result = await queryClient.fetchQuery({
        queryKey: queryKeys.coding.files(workspace),
        queryFn: () => listCodingWorkspaceFiles(workspace),
        staleTime: 5_000,
      })
      return result.files
    } catch {
      // Keep the current panel state; the panel query will surface listing errors.
      return null
    }
  }, [queryClient, workspace])

  /** Show a workspace-relative file in the dock; false when it is not listed. */
  const openWorkspaceFile = useCallback(async (cleanPath: string): Promise<boolean> => {
    if (!workspace) return false
    if (fileViewer?.path === cleanPath) {
      showFile(fileViewer)
      return true
    }
    const file = (await listWorkspaceFiles())?.find((item) => item.path === cleanPath)
    if (file) showFile(file)
    return Boolean(file)
  }, [fileViewer, listWorkspaceFiles, showFile, workspace])

  const showDiff = useCallback((path: string, status?: ChangedFileStatus) => {
    if (!workspace) return
    if (isMobile) {
      setMobileSidebarOpen(false)
    }
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    const state = useGitPanelStore.getState()
    state.setSubTab(workspace, 'changes')
    const expanded = state.workspaces[workspace]?.expandedDiffs ?? []
    if (!expanded.includes(path)) {
      state.setExpandedDiffs(workspace, [...expanded, path])
    }
    setDockDiffRequest((prev) => ({ path, status, key: (prev?.key ?? 0) + 1 }))
  }, [closeOtherMobileOverlays, isMobile, workspace])

  const handleDiffOpen = useCallback((ref: FileRef & { status?: ChangedFileStatus }) => {
    const cited = workspace ? workspaceRelativePath(ref.path, workspace) : null
    if (!workspace || !cited) return
    showDiff(cited, ref.status)
  }, [showDiff, workspace])

  const handleOpenPreview = useCallback((target: PreviewTarget, options?: { focusOnly?: boolean }) => {
    if (!workspace) return
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    setDockPreviewRequest((prev) => ({ target, key: (prev?.key ?? 0) + 1, ...(options?.focusOnly ? { focusOnly: true } : {}) }))
  }, [closeOtherMobileOverlays, isMobile, workspace])

  const handleOpenAttachment = useCallback((item: FileLightboxItem) => {
    if (!workspace) return
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    setDockAttachmentRequest((prev) => ({ item, key: (prev?.key ?? 0) + 1 }))
  }, [closeOtherMobileOverlays, isMobile, workspace])

  const handleMentionFileOpen = useCallback(async (path: string) => {
    // ``src/App.tsx#L42-L71`` (a mention or a design feedback source) opens
    // the file on that range, like a ``src/App.tsx:42-71`` reference in text.
    const ref = parseMentionRef(path)
    if (!ref.path || !(await openWorkspaceFile(ref.path))) return
    if (ref.line) useFileRevealStore.getState().reveal(ref.path, ref.line, ref.endLine)
  }, [openWorkspaceFile])

  const handleFileRefOpen = useCallback(async (ref: FileRef) => {
    const cited = workspace ? workspaceRelativePath(ref.path, workspace) : null
    if (!workspace || !cited) return
    const files = (await listWorkspaceFiles()) ?? []
    const { leadName, agentStreams } = useAgentStore.getState()
    const match = resolveWorkspaceRef(cited, files.map((file) => file.path), sessionTouchedPaths(agentStreams, leadName, workspace))
    if (match.kind === 'ambiguous') {
      closeOtherMobileOverlays('palette')
      const lines = ref.line ? `:${ref.line}${ref.endLine ? `-${ref.endLine}` : ''}` : ''
      useUIStore.getState().openQuickOpen(`${cited}${lines}`)
      return
    }
    const file = match.kind === 'file' ? files.find((item) => item.path === match.path) : undefined
    if (!file) {
      useToastStore.getState().push({ tone: 'info', title: 'File not found', description: `No file in this workspace matches ${cited}.` })
      return
    }
    showFile(file)
    if (ref.line) useFileRevealStore.getState().reveal(file.path, ref.line, ref.endLine)
  }, [closeOtherMobileOverlays, listWorkspaceFiles, showFile, workspace])

  // The terminal's file links (⌘/Ctrl+click on ``src/a.ts:42``) ask for the
  // file here, since the terminal sits inside the dock it would open into.
  useEffect(() => onOpenWorkspaceFileRequest((ref) => { void handleFileRefOpen(ref) }), [handleFileRefOpen])

  // Cross-platform overlay toggles: when opening one overlay, close the rest.
  // closeOtherMobileOverlays now coordinates todos/files/capabilities on both
  // desktop and mobile; the drawer guards stay mobile-only.
  const handleToggleRunPicker = useCallback(() => {
    if (!useUIStore.getState().runPickerOpen) closeOtherMobileOverlays('capabilities')
    toggleRunPicker()
  }, [closeOtherMobileOverlays, toggleRunPicker])

  // Second press of the same view's shortcut hides the dock; otherwise the
  // dock opens (if needed) and focuses that view's tab.
  const toggleDockView = useCallback((view: DockView) => {
    if (workspacePanel !== null && dockActiveView === view) {
      setWorkspacePanel(null)
      return
    }
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    setDockViewRequest((prev) => ({ view, key: (prev?.key ?? 0) + 1 }))
  }, [closeOtherMobileOverlays, workspacePanel, dockActiveView])

  const handleToggleScheduler = useCallback(() => {
    if (schedulerInDock) {
      toggleDockView('schedule')
      return
    }
    if (!useUIStore.getState().schedulerOpen) closeOtherMobileOverlays('scheduler')
    toggleScheduler()
  }, [closeOtherMobileOverlays, schedulerInDock, toggleDockView, toggleScheduler])

  const handleOpenScheduler = useCallback(() => {
    if (schedulerInDock) {
      closeOtherMobileOverlays('workspace-panel')
      setWorkspacePanel((value) => value ?? 'changed')
      setDockViewRequest((prev) => ({ view: 'schedule', key: (prev?.key ?? 0) + 1 }))
      return
    }
    if (useUIStore.getState().schedulerOpen) return
    closeOtherMobileOverlays('scheduler')
    toggleScheduler()
  }, [closeOtherMobileOverlays, schedulerInDock, toggleScheduler])

  // A deep link (``/scheduler``, the home-screen scheduled-tasks widget) asked
  // for the scheduler, possibly before this view mounted. Taken once, so a
  // remount does not reopen it. With a workspace it opens the Schedule tab at
  // once; without one it waits for the workspace to be restored before the
  // overlay, the only surface left, takes it.
  const schedulerOpenPending = useUIStore((s) => s.schedulerOpenPending)
  useEffect(() => {
    if (!schedulerOpenPending) return undefined
    const take = () => {
      if (useUIStore.getState().takeSchedulerOpenRequest()) handleOpenScheduler()
    }
    if (workspace) {
      take()
      return undefined
    }
    const timer = window.setTimeout(take, SCHEDULER_LINK_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [handleOpenScheduler, schedulerOpenPending, workspace])

  const handleTogglePalette = useCallback(() => {
    if (!useUIStore.getState().paletteOpen) closeOtherMobileOverlays('palette')
    togglePalette()
  }, [closeOtherMobileOverlays, togglePalette])

  // Session Settings holds the model picker, focused when it opens.
  const handleSwitchModel = useCallback(() => {
    if (!useUIStore.getState().runPickerOpen) handleToggleRunPicker()
  }, [handleToggleRunPicker])

  const handleToggleQuickOpen = useCallback(() => {
    if (!useUIStore.getState().quickOpenOpen) closeOtherMobileOverlays('palette')
    toggleQuickOpen()
  }, [closeOtherMobileOverlays, toggleQuickOpen])

  const handleSetShowTodos = useCallback<typeof setShowTodos>((value) => {
    setShowTodos((prev) => {
      const next = typeof value === 'function' ? value(prev) : value
      if (next && !prev) closeOtherMobileOverlays('todos')
      return next
    })
  }, [closeOtherMobileOverlays])

  const handleToggleTasks = useCallback(() => {
    if (dockViewsEnabled) toggleDockView('tasks')
    else handleSetShowTodos((value) => !value)
  }, [dockViewsEnabled, handleSetShowTodos, toggleDockView])

  // The fallback popover must not linger when the dock takes over (e.g. a
  // workspace attaches while it is open on desktop).
  useEffect(() => {
    if (dockViewsEnabled) setShowTodos(false)
  }, [dockViewsEnabled])

  const handleOpenPlan = useCallback(() => {
    if (!workspace) {
      handleSetShowTodos(true)
      return
    }
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    setDockViewRequest((prev) => ({ view: 'plan', key: (prev?.key ?? 0) + 1 }))
  }, [closeOtherMobileOverlays, handleSetShowTodos, isMobile, workspace])

  const handleOpenSideQuestions = useCallback((sessionId: string) => {
    if (!dockViewsEnabled) {
      useBtwStore.getState().reopen(sessionId)
      return
    }
    setWorkspacePanel((value) => value ?? 'changed')
    setDockViewRequest((prev) => ({ view: 'btw', key: (prev?.key ?? 0) + 1 }))
  }, [dockViewsEnabled])

  // The session's goal: the dock's Goal tab, in the drawer on phones (as the
  // plan is). Without a workspace there is no dock to show it in.
  const handleOpenGoal = useCallback(() => {
    if (!workspace) return
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    setDockViewRequest((prev) => ({ view: 'goal', key: (prev?.key ?? 0) + 1 }))
  }, [closeOtherMobileOverlays, isMobile, workspace])

  // A new plan review brings the plan forward on desktop, once per review; on phones the transcript card opens it.
  const planReviewId = useAgentStore((s) => openPlanReview(s)?.id ?? null)
  const autoOpenedReviewRef = useRef<string | null>(null)
  useEffect(() => {
    if (!dockViewsEnabled || !planReviewId || autoOpenedReviewRef.current === planReviewId) return
    autoOpenedReviewRef.current = planReviewId
    handleOpenPlan()
  }, [dockViewsEnabled, handleOpenPlan, planReviewId])

  const handleToggleFilesPanel = handleWorkspaceFiles

  // Open Terminal: show the last terminal, or start one — needs an attached
  // workspace. Ensures the Review panel is visible, then bumps the
  // key so WorkspacePanel shows or opens its terminal tab (cwd = project).
  const handleOpenTerminal = useCallback(() => {
    if (!workspace) return
    setWorkspacePanel((prev) => prev ?? 'files')
    setTerminalOpenKey((k) => k + 1)
  }, [workspace])

  // "Command finished" notices for this workspace's hidden terminals; Show
  // brings that terminal up through Open Terminal.
  const showTerminal = useCallback((id: string) => {
    requestTerminalShow(id)
    handleOpenTerminal()
  }, [handleOpenTerminal])
  useTerminalFinishedNotice(workspace, showTerminal)

  // Run in terminal (a shell code block's button): open the Review panel and
  // hand the command to the dock, which picks the shell. Registered only with
  // a workspace, so blocks offer the button only where a terminal can open.
  useEffect(() => {
    if (!workspace) return
    return registerTerminalRunner((command) => {
      setWorkspacePanel((prev) => prev ?? 'files')
      setTerminalRunRequest((prev) => ({ command, key: (prev?.key ?? 0) + 1 }))
    })
  }, [workspace])

  const requestDockLayout = useCallback((action: DockLayoutRequest['action']) => {
    setDockLayoutRequest((prev) => ({ action, key: (prev?.key ?? 0) + 1 }))
  }, [])

  // ⌘\ / ⌘⇧\ — split the focused pane right or down, as often as there is
  // room. Desktop only: phones have one sheet.
  const splitDock = useCallback((action: 'split-right' | 'split-down') => {
    if (!workspace || isMobile) return
    setWorkspacePanel((value) => value ?? 'changed')
    requestDockLayout(action)
  }, [isMobile, requestDockLayout, workspace])
  const handleSplitDock = useCallback(() => splitDock('split-right'), [splitDock])
  const handleSplitDockDown = useCallback(() => splitDock('split-down'), [splitDock])

  // A plugin's panel was asked for (``usePluginPanelStore``): the dock opens and shows it.
  const revealReviewPanel = useCallback(() => { if (!workspace) return; if (isMobile) setMobileSidebarOpen(false); closeOtherMobileOverlays('workspace-panel'); setWorkspacePanel((value) => value ?? 'changed') }, [closeOtherMobileOverlays, isMobile, workspace])
  // Native menu items for actions without a keyboard shortcut.
  useEffect(() => {
    const routes: [string, () => void][] = [
      [APP_EVENTS.toggleScheduler, handleToggleScheduler],
      [APP_EVENTS.openScheduler, handleOpenScheduler],
      [APP_EVENTS.openWorkspace, handleOpenWorkspaceDialog],
      [APP_EVENTS.searchSessions, handleSearchSessions],
      [APP_EVENTS.openTerminal, handleOpenTerminal],
      [APP_EVENTS.openPlan, handleOpenPlan],
      [APP_EVENTS.splitReviewPanel, handleSplitDock],
      [APP_EVENTS.splitReviewPanelDown, handleSplitDockDown],
      [APP_EVENTS.resetLayout, () => useLayoutStore.getState().resetLayout()],
      [APP_EVENTS.openReviewPanel, revealReviewPanel],
    ]
    for (const [event, handler] of routes) window.addEventListener(event, handler)
    return () => {
      for (const [event, handler] of routes) window.removeEventListener(event, handler)
    }
  }, [handleOpenPlan, handleOpenScheduler, handleOpenTerminal, handleOpenWorkspaceDialog, handleSearchSessions, handleSplitDock, handleSplitDockDown, handleToggleScheduler, revealReviewPanel])

  // ── Mobile edge-swipe drawers ──────────────────────────────────────────────
  //
  // One controller owns every mobile drawer so only ONE can be open at a
  // time. Left-edge opens the session sidebar; right-edge opens the Review
  // panel, so only with a workspace attached.
  const workspacePanelOpenForSwipe = Boolean(workspace) && !phoneStack?.atSessions

  // Single source of truth for "what is open right now". Closing routes to
  // whichever drawer the id names, so swipe-to-close hits the right one.
  const activeDrawer: string | null = mobileSidebarOpen
    ? 'sidebar'
    : workspacePanel !== null
      ? 'workspace-panel'
      : null

  const closeAllDrawers = useCallback(() => {
    setMobileSidebarOpen(false)
    setWorkspacePanel(null)
    setFileViewer(null)
  }, [])

  const openLeftDrawer = useCallback(() => {
    // Opening the sidebar must vacate every other overlay first.
    closeOtherMobileOverlays('sidebar')
    setWorkspacePanel(null)
    setFileViewer(null)
    setMobileSidebarOpen(true)
  }, [closeOtherMobileOverlays])

  const openRightDrawer = useCallback(() => {
    // Opening the Review panel must vacate the sidebar + other overlays first.
    if (!workspacePanelOpenForSwipe) return
    setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
  }, [closeOtherMobileOverlays, workspacePanelOpenForSwipe])

  // The drawers follow the finger through ``lib/drawer-motion`` (DOM writes,
  // no state), so this view does not re-render per touchmove.
  const { handlers: edgeSwipeHandlers } = useEdgeSwipe({
    activeDrawer,
    left: phoneStack ? undefined : { id: 'sidebar', open: openLeftDrawer },
    right: workspacePanelOpenForSwipe ? { id: 'workspace-panel', open: openRightDrawer } : undefined,
    close: closeAllDrawers,
  })

  // Android Back closes an open drawer before it navigates. Drawers are not
  // keyboard layers, so they register with the Back handler directly.
  useBackHandler(isMobile && (activeDrawer !== null || fileViewer !== null), closeAllDrawers)

  return {
    mobileSidebarOpen,
    setMobileSidebarOpen,
    workspacePanel,
    setWorkspacePanel,
    fileViewer,
    setFileViewer,
    fileOpenKey,
    setFileOpenKey,
    terminalOpenKey,
    handledTerminalOpenKeyRef,
    terminalRunRequest,
    handledTerminalRunKeyRef,
    dockViewRequest,
    handledDockViewKeyRef,
    dockDiffRequest,
    handledDockDiffRequestKeyRef,
    dockPreviewRequest,
    handledDockPreviewRequestKeyRef,
    dockAttachmentRequest,
    handledDockAttachmentRequestKeyRef,
    dockLayoutRequest,
    handledDockLayoutKeyRef,
    dockLauncherFocusKey,
    handledDockLauncherFocusKeyRef,
    dockActiveView,
    setDockActiveView,
    dockViewsEnabled,
    schedulerInDock,
    sidebarCollapsed,
    setSidebarCollapsed,
    sidebarDrawer,
    sidebarDrawerOpen,
    setSidebarDrawerOpen,
    handleSplitDock,
    handleSplitDockDown,
    openWorkspaceDialogKey,
    searchSessionsKey,
    showTodos,

    closeOtherMobileOverlays,
    handleWorkspaceFiles,
    handleOpenGit,
    handleSidebarToggle,
    handleOpenWorkspaceDialog,
    handleFileSelect,
    handleMentionFileOpen,
    handleFileRefOpen,
    handleDiffOpen,
    handleOpenPreview,
    handleOpenAttachment,
    handleToggleRunPicker,
    handleToggleScheduler,
    handleTogglePalette,
    handleSwitchModel,
    handleToggleQuickOpen,
    handleSetShowTodos,
    handleToggleTasks,
    handleOpenPlan,
    handleOpenSideQuestions,
    handleOpenGoal,
    handleToggleFilesPanel,
    handleOpenTerminal,
    closeAllDrawers,
    openLeftDrawer,
    openRightDrawer,

    edgeSwipeHandlers,
  }
}
