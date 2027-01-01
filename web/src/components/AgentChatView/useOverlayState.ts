/**
 * useOverlayState — mobile/desktop panel & drawer state for AgentChatView.
 *
 * Owns every "big surface" toggle in the chat layout: the session
 * sidebar, the workspace panel + detached file viewer, the
 * workspace files panel, mobile chat-actions
 * menu, and the mobile edge-swipe drawer controller that ties sidebar /
 * actions / workspace-panel together as a single-open-at-a-time group.
 *
 * ── Mobile single-overlay rule ──────────────────────────────────────────
 *
 * On mobile every large surface — the session sidebar, chat-actions menu,
 * workspace panel, session settings (agent capabilities), the
 * scheduler, the files panel and the command palette
 * — is a full-screen or near-full-screen overlay. Having two open at once
 * is always a layering bug, so opening any one closes all the others.
 *
 * ``useUIStore`` already enforces this *among* scheduler / capabilities /
 * palette, and ``useEdgeSwipe`` enforces it among the drawers — but the
 * two islands plus the files panel never coordinated across each
 * other. ``closeOtherMobileOverlays`` is the cross-island bridge.
 *
 * Mobile-only: sidebar / chat-actions / workspace-panel are full-screen
 * overlays that shouldn't stack — guarded behind ``isMobile``.
 * Files / capabilities / scheduler / palette are shared surfaces
 * that must not stack on *either* platform, so those run unconditionally.
 *
 * ── Desktop dock views ──────────────────────────────────────────────────
 *
 * On desktop with a workspace, the scheduler opens as a review-dock tab
 * instead of the overlay. Every way in (the
 * sidebar's Scheduled section, the command palette, the menu and ⌘ shortcut,
 * a ``/scheduler`` or deep link) goes through the same opener, so scheduled
 * tasks never open as an overlay while a Review panel can: the overlay is
 * only for a window with no workspace. Every request to the dock (a view, a
 * diff, a preview, an attachment, a terminal, the launcher's focus)
 * is a slot of one machine (``dock-requests-state``): pending until the dock
 * takes it up, so a dock that mounts in response still honours it, and
 * delivered after, so a later ⌘D does not replay it. The dock reports its
 * active view back so a second press of the same shortcut hides the dock
 * (VS Code's panel toggle).
 *
 * Phones with a workspace open the scheduler in the dock sheet as well: it
 * is full-screen either way, and the sheet adds swipe-to-close and the
 * Changes / Files / Terminal tabs.
 *
 * `/btw` side questions are a dock tab on desktop with a workspace,
 * otherwise the panel above the composer.
 *
 * The session plan opens as a Plan tab on every platform with a workspace
 * (the dock sheet on phones). Desktop brings it forward by itself once per
 * plan review, so the plan the agent submitted is on screen to review.
 *
 * ── Desktop layout ──────────────────────────────────────────────────────
 *
 * The sidebar is a panel beside the chat on the stage; below 1024px, and
 * below 1280px while the canvas is open, it is a drawer over the chat, open
 * only until a click outside, Escape or a pick (``sidebarIsDrawer``,
 * design/redesign.md → Narrow windows). Whether
 * the Review panel is open is remembered per window. Splitting the Review panel
 * and opening a terminal reach the dock as keyed requests, like views.
 */
import { usePlanReview } from '@/components/PlanReview/plan-review-state'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { Dispatch, HTMLAttributes, SetStateAction } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { listCodingWorkspaceFiles, statCodingWorkspaceFile } from '@/api/client'
import { queryKeys } from '@/queries'
import { useAgentStore } from '@/stores/useAgentStore'
import { useBtwStore } from '@/stores/useBtwStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen } from '@/stores/overlay-state'
import { serveOverlayRequestWhen } from '@/stores/overlay-request-state'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { onOpenWorkspaceFileRequest } from '@/lib/files/open-file-request'
import { useToastStore } from '@/stores/useToastStore'
import { parseMentionRef, resolveWorkspaceRef, workspaceRelativePath, type FileRef } from '@/utils/file-refs'
import { resolveSidebarCollapsed, sidebarAutoExpandFrom, sidebarIsDrawer } from '@/lib/workbench-layout'
import { useTouchFirst } from '@/hooks/use-touch-first'
import { useViewportAtLeast, useViewportMatches } from '@/hooks/use-viewport-width'
import { useEdgeSwipe, type EdgeSwipeHandlers } from '@/hooks/use-edge-swipe'
import { requestCanvasClose } from '@/components/WorkspacePanel/canvas-close-guard'
import { useCanvasEdgeBack } from './useCanvasEdgeBack'
import { APP_EVENTS } from '@/lib/app-events'
import { registerTerminalRunner } from '@/lib/terminal-run'
import { requestTerminalShow } from '@/stores/useTerminalStore'
import { useTerminalFinishedNotice } from '../Terminal/use-terminal-finished-notice'
import { useBackHandler } from '@/lib/back/back-button'
import type { WorkspaceFileInfo } from '@/api/types'
import type { AttachmentTabRequest, DiffTabRequest, DockView, DockViewRequest, PreviewTabRequest, TerminalRunRequest } from '../WorkspacePanel/dock-tabs'
import {
  NO_DOCK_REQUESTS,
  dockRequestsStep,
  pendingKey,
  pendingRequest,
  type DockRequestSlot,
  type DockRequestsEvent,
} from '../WorkspacePanel/dock-requests-state'
import type { FileLightboxItem } from '../FileLightbox'
import type { PreviewTarget } from '@/api/preview'
import type { ChangedFileStatus } from '../WorkspacePanel/diff-helpers'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { sessionTouchedPaths } from './helpers'
import { overlaysToClose, type MobileOverlay } from './mobileOverlays'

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
  /** The dock has not yet opened a terminal asked for; ``0`` when none waits. */
  terminalOpenKey: number
  /** Run in terminal: a shell code block's command, for the dock to run. */
  terminalRunRequest: TerminalRunRequest | null
  dockViewRequest: DockViewRequest | null
  dockDiffRequest: DiffTabRequest | null
  dockPreviewRequest: PreviewTabRequest | null
  dockAttachmentRequest: AttachmentTabRequest | null
  /** Grows when the user opens the Review panel; an empty one focuses its launcher. */
  dockLauncherFocusKey: number
  /** The dock took the request with this key up: it is no longer offered (a remounted dock does not replay it). */
  onDockRequestHandled: (slot: DockRequestSlot, key: number) => void
  /** Dock view tab currently focused in the mounted dock, else ``null``. */
  dockActiveView: DockView | null
  setDockActiveView: Dispatch<SetStateAction<DockView | null>>
  /** True when dock views (Plan, side questions…) open as dock tabs (desktop + workspace). */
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
  openWorkspaceDialogKey: number
  /** Bumped by ⌘⇧F: the sidebar opens its session search. */
  searchSessionsKey: number

  closeOtherMobileOverlays: (keep: MobileOverlay) => void
  handleWorkspaceFiles: () => void
  /** Opens the dock on its Changes tab, or shows the open one (workspace only). */
  handleOpenGit: () => void
  /** Opens the dock on its History tab, or shows the open one (workspace only). */
  handleOpenHistory: () => void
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
  /** Show the session plan: the dock's Plan tab. */
  handleOpenPlan: () => void
  /**
   * Show the session's `/btw` side questions: the dock's BTW tab on desktop
   * with a workspace, else the panel above the composer. Never hides them.
   */
  handleOpenSideQuestions: (sessionId: string) => void
  /** Show the session goal: the dock's Goal tab (the drawer on phones). */
  handleOpenResult: () => void
  handleToggleFilesPanel: () => void
  handleOpenTerminal: () => void
  closeAllDrawers: () => void
  openLeftDrawer: () => void
  openRightDrawer: () => void

  edgeSwipeHandlers: EdgeSwipeHandlers
  canvasBackHandlers: HTMLAttributes<HTMLElement>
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
  // Everything asked of the Review panel (a terminal needs an attached
  // workspace): pending until the dock takes it up, then delivered.
  const [dockRequests, moveDockRequest] = useReducer(dockRequestsStep, NO_DOCK_REQUESTS)
  const terminalOpenKey = pendingKey(dockRequests, 'terminalOpen')
  const terminalRunRequest = pendingRequest(dockRequests, 'terminalRun')
  const dockViewRequest = pendingRequest(dockRequests, 'view')
  const dockDiffRequest = pendingRequest(dockRequests, 'diff')
  const dockPreviewRequest = pendingRequest(dockRequests, 'preview')
  const dockAttachmentRequest = pendingRequest(dockRequests, 'attachment')
  const dockLauncherFocusKey = pendingKey(dockRequests, 'launcherFocus')
  const onDockRequestHandled = useCallback((slot: DockRequestSlot, key: number) => {
    moveDockRequest({ slot, type: 'deliver', key } as DockRequestsEvent)
  }, [])
  const [dockActiveView, setDockActiveView] = useState<DockView | null>(null)
  const dockViewsEnabled = !isMobile && Boolean(workspace)
  // A phone opens Scheduled tasks as a sheet over whatever is on screen
  // (Sessions has it in its toolbar), never inside the chat's Review panel.
  const schedulerInDock = Boolean(workspace) && !phoneStack
  // Desktop sidebar collapse is persisted in the layout store. Until the user
  // toggles it once, wide windows open with the sidebar expanded (a touch
  // tablet from an iPad's landscape width, as iPadOS apps do).
  const storedSidebarCollapsed = useLayoutStore((s) => s.sidebarCollapsed)
  const touchFirst = useTouchFirst()
  const wideViewport = useViewportAtLeast(sidebarAutoExpandFrom(touchFirst))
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
  const dockBesideChat = dockViewsEnabled && workspacePanel !== null
  const isDrawerWidth = useCallback(
    (width: number) => sidebarIsDrawer(width, { dockOpen: dockBesideChat }),
    [dockBesideChat],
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
        if (workspacePanel === null) {
          moveDockRequest({ slot: 'launcherFocus', type: 'post', payload: {} })
          setWorkspacePanel('changed')
        } else {
          requestCanvasClose(() => setWorkspacePanel(null))
        }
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

  // Shows the canvas (in the drawer on phones); a no-op without a workspace.
  const revealReviewPanel = useCallback(() => {
    if (!workspace) return
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
  }, [closeOtherMobileOverlays, isMobile, workspace])
  const openDockView = useCallback((view: DockView) => {
    if (!workspace) return
    revealReviewPanel()
    moveDockRequest({ slot: 'view', type: 'post', payload: { view } })
  }, [revealReviewPanel, workspace])
  const handleOpenGit = useCallback(() => openDockView('review'), [openDockView])
  const handleOpenHistory = useCallback(() => openDockView('history'), [openDockView])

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

  /** A file the listing leaves out (a big gitignored folder), by its exact
   *  workspace-relative path; ``undefined`` when there is none. */
  const statWorkspaceFile = useCallback(async (cleanPath: string): Promise<WorkspaceFileInfo | undefined> => {
    if (!workspace) return undefined
    try {
      return (await statCodingWorkspaceFile(workspace, cleanPath)) ?? undefined
    } catch {
      return undefined
    }
  }, [workspace])

  /** Show a workspace-relative file in the dock; false when it is not listed. */
  const openWorkspaceFile = useCallback(async (cleanPath: string): Promise<boolean> => {
    if (!workspace) return false
    if (fileViewer?.path === cleanPath) {
      showFile(fileViewer)
      return true
    }
    const file = (await listWorkspaceFiles())?.find((item) => item.path === cleanPath) ?? (await statWorkspaceFile(cleanPath))
    if (file) showFile(file)
    return Boolean(file)
  }, [fileViewer, listWorkspaceFiles, showFile, statWorkspaceFile, workspace])

  const showDiff = useCallback((path: string, status?: ChangedFileStatus) => {
    if (!workspace) return
    revealReviewPanel()
    const state = useGitPanelStore.getState()
    const expanded = state.workspaces[workspace]?.expandedDiffs ?? []
    if (!expanded.includes(path)) {
      state.setExpandedDiffs(workspace, [...expanded, path])
    }
    moveDockRequest({ slot: 'diff', type: 'post', payload: { path, status } })
  }, [revealReviewPanel, workspace])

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
    moveDockRequest({ slot: 'preview', type: 'post', payload: { target, ...(options?.focusOnly ? { focusOnly: true } : {}) } })
  }, [closeOtherMobileOverlays, isMobile, workspace])

  const handleOpenAttachment = useCallback((item: FileLightboxItem) => {
    if (!workspace) return
    if (isMobile) setMobileSidebarOpen(false)
    closeOtherMobileOverlays('workspace-panel')
    setWorkspacePanel((value) => value ?? 'changed')
    moveDockRequest({ slot: 'attachment', type: 'post', payload: { item } })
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
    const file = match.kind === 'file' ? files.find((item) => item.path === match.path) : await statWorkspaceFile(cited)
    if (!file) {
      useToastStore.getState().push({ tone: 'info', title: 'File not found', description: `No file in this workspace matches ${cited}.` })
      return
    }
    showFile(file)
    if (ref.line) useFileRevealStore.getState().reveal(file.path, ref.line, ref.endLine)
  }, [closeOtherMobileOverlays, listWorkspaceFiles, showFile, statWorkspaceFile, workspace])

  // The terminal's file links (⌘/Ctrl+click on ``src/a.ts:42``) ask for the
  // file here, since the terminal sits inside the dock it would open into.
  useEffect(() => onOpenWorkspaceFileRequest((ref) => { void handleFileRefOpen(ref) }), [handleFileRefOpen])

  // Cross-platform overlay toggles: when opening one overlay, close the rest.
  // closeOtherMobileOverlays now coordinates files/capabilities on both
  // desktop and mobile; the drawer guards stay mobile-only.
  const handleToggleRunPicker = useCallback(() => {
    if (!isOverlayOpen(useUIStore.getState(), 'runPicker')) closeOtherMobileOverlays('capabilities')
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
    moveDockRequest({ slot: 'view', type: 'post', payload: { view } })
  }, [closeOtherMobileOverlays, workspacePanel, dockActiveView])

  const handleToggleScheduler = useCallback(() => {
    if (schedulerInDock) {
      toggleDockView('schedule')
      return
    }
    if (!isOverlayOpen(useUIStore.getState(), 'scheduler')) closeOtherMobileOverlays('scheduler')
    toggleScheduler()
  }, [closeOtherMobileOverlays, schedulerInDock, toggleDockView, toggleScheduler])

  const handleOpenScheduler = useCallback(() => {
    if (schedulerInDock) {
      closeOtherMobileOverlays('workspace-panel')
      setWorkspacePanel((value) => value ?? 'changed')
      moveDockRequest({ slot: 'view', type: 'post', payload: { view: 'schedule' } })
      return
    }
    if (isOverlayOpen(useUIStore.getState(), 'scheduler')) return
    closeOtherMobileOverlays('scheduler')
    toggleScheduler()
  }, [closeOtherMobileOverlays, schedulerInDock, toggleScheduler])

  // Usage was asked for (``openTelemetry``: the palette, a turn's usage, the
  // phone toolbar, a ``/telemetry`` link). With a workspace it opens the
  // canvas's Usage tab, as Automations does; without one the overlay is the
  // only surface left.
  const handleOpenUsage = useCallback(() => {
    if (schedulerInDock) {
      useUIStore.getState().closeTelemetry()
      closeOtherMobileOverlays('workspace-panel')
      setWorkspacePanel((value) => value ?? 'changed')
      moveDockRequest({ slot: 'view', type: 'post', payload: { view: 'usage' } })
    } else {
      useUIStore.getState().openTelemetry()
    }
  }, [closeOtherMobileOverlays, schedulerInDock])

  // A surface asked for (``overlayRequest``: a ``/scheduler`` or
  // ``/telemetry`` link, Usage from anywhere),
  // possibly before this view mounted. Taken once, so a remount does not
  // reopen it; ``serveOverlayRequestWhen`` says whether now, or after a
  // restored workspace has had time to arrive and give it the canvas.
  const asked = useUIStore((s) => s.overlayRequest)
  useEffect(() => {
    if (asked.kind === 'none') return undefined
    const serve = () => {
      const taken = useUIStore.getState().takeOverlayRequest()
      if (taken?.kind === 'scheduler') handleOpenScheduler()
      else if (taken?.kind === 'usage') handleOpenUsage()
    }
    const when = serveOverlayRequestWhen(asked, {
      workspace: Boolean(workspace),
      phone: isMobile,
      usageUp: isOverlayOpen(useUIStore.getState(), 'telemetry'),
    })
    if (when === 'now') {
      serve()
      return undefined
    }
    const timer = window.setTimeout(serve, SCHEDULER_LINK_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [asked, handleOpenScheduler, handleOpenUsage, isMobile, workspace])

  const handleTogglePalette = useCallback(() => {
    if (!isOverlayOpen(useUIStore.getState(), 'palette')) closeOtherMobileOverlays('palette')
    togglePalette()
  }, [closeOtherMobileOverlays, togglePalette])

  // Session Settings holds the model picker, focused when it opens.
  const handleSwitchModel = useCallback(() => {
    if (!isOverlayOpen(useUIStore.getState(), 'runPicker')) handleToggleRunPicker()
  }, [handleToggleRunPicker])

  const handleToggleQuickOpen = useCallback(() => {
    if (!isOverlayOpen(useUIStore.getState(), 'quickOpen')) closeOtherMobileOverlays('palette')
    toggleQuickOpen()
  }, [closeOtherMobileOverlays, toggleQuickOpen])

  const handleOpenPlan = useCallback(() => openDockView('plan'), [openDockView])

  const handleOpenSideQuestions = useCallback((sessionId: string) => {
    if (!dockViewsEnabled) {
      useBtwStore.getState().reopen(sessionId)
      return
    }
    setWorkspacePanel((value) => value ?? 'changed')
    moveDockRequest({ slot: 'view', type: 'post', payload: { view: 'btw' } })
  }, [dockViewsEnabled])

  // The session's goal: the canvas's Result tab, in the drawer on phones (as
  // the plan is). Without a workspace there is no dock to show it in.
  const handleOpenResult = useCallback(() => openDockView('result'), [openDockView])

  // A plan the agent submits brings the plan forward on desktop, once per
  // submitted revision; on phones the transcript card opens it. The plan is
  // loaded by then, so the canvas opens on the Plan tab, never the launcher.
  const shownSessionId = useAgentStore((s) => s.sessionId)
  const { plan: shownPlan, waiting: planWaits } = usePlanReview(shownSessionId)
  const planReviewId = planWaits && shownPlan ? `${shownSessionId}:${shownPlan.review?.revision ?? shownPlan.revision}` : null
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
    moveDockRequest({ slot: 'terminalOpen', type: 'post', payload: {} })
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
      moveDockRequest({ slot: 'terminalRun', type: 'post', payload: { command } })
    })
  }, [workspace])

  // Native menu items for actions without a keyboard shortcut.
  useEffect(() => {
    const routes: [string, () => void][] = [
      [APP_EVENTS.toggleScheduler, handleToggleScheduler],
      [APP_EVENTS.openScheduler, handleOpenScheduler],
      [APP_EVENTS.openWorkspace, handleOpenWorkspaceDialog],
      [APP_EVENTS.searchSessions, handleSearchSessions],
      [APP_EVENTS.openTerminal, handleOpenTerminal],
      [APP_EVENTS.openPlan, handleOpenPlan],
      [APP_EVENTS.openChanges, handleOpenGit],
      [APP_EVENTS.resetLayout, () => useLayoutStore.getState().resetLayout()],
      [APP_EVENTS.openReviewPanel, revealReviewPanel],
    ]
    for (const [event, handler] of routes) window.addEventListener(event, handler)
    return () => {
      for (const [event, handler] of routes) window.removeEventListener(event, handler)
    }
  }, [handleOpenGit, handleOpenPlan, handleOpenScheduler, handleOpenTerminal, handleOpenWorkspaceDialog, handleSearchSessions, handleToggleScheduler, revealReviewPanel])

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
    // A phone's canvas is a page: this swipe opens it, useCanvasEdgeBack goes back.
    right: workspacePanelOpenForSwipe && !(phoneStack && workspacePanel !== null) ? { id: 'workspace-panel', open: openRightDrawer } : undefined,
    close: closeAllDrawers,
  })
  // ...and goes back to the chat by the left-edge swipe, as a stacked page.
  const canvasPage = Boolean(phoneStack) && workspacePanel !== null
  const { handlers: canvasBackHandlers, driver: canvasGesture } = useCanvasEdgeBack({ open: canvasPage, close: () => setWorkspacePanel(null) })

  // Android Back closes an open drawer before it navigates (drawers are not
  // keyboard layers); the canvas asks first over unsaved input.
  useBackHandler(isMobile && (activeDrawer !== null || fileViewer !== null), () => {
    if (fileViewer !== null || mobileSidebarOpen) closeAllDrawers()
    else requestCanvasClose(closeAllDrawers)
  }, { gesture: canvasPage && fileViewer === null && !mobileSidebarOpen ? canvasGesture : undefined })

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
    terminalRunRequest,
    dockViewRequest,
    dockDiffRequest,
    dockPreviewRequest,
    dockAttachmentRequest,
    dockLauncherFocusKey,
    onDockRequestHandled,
    dockActiveView,
    setDockActiveView,
    dockViewsEnabled,
    schedulerInDock,
    sidebarCollapsed,
    setSidebarCollapsed,
    sidebarDrawer,
    sidebarDrawerOpen,
    setSidebarDrawerOpen,
    openWorkspaceDialogKey,
    searchSessionsKey,

    closeOtherMobileOverlays,
    handleWorkspaceFiles,
    handleOpenGit,
    handleOpenHistory,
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
    handleOpenPlan,
    handleOpenSideQuestions,
    handleOpenResult,
    handleToggleFilesPanel,
    handleOpenTerminal,
    closeAllDrawers,
    openLeftDrawer,
    openRightDrawer,

    edgeSwipeHandlers,
    canvasBackHandlers,
  }
}
