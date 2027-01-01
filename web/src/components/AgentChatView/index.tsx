/**
 * AgentChatView — top-level layout for the agent chat route.
 *
 * Wires the parts in this folder together: the frame (``ChatFrame``): on
 * desktop the stage, with the header inside the chat panel; the chat column (``ChatPlaceholders``, the
 * draft screen, ``ActiveAgentView``, then ``ChatComposer``, whose
 * ``HandledByStrip`` names the session that handed this one its work); the
 * Review dock (``useDockCover``); the panels and
 * the Command Palette. Mount-time SSE connect + session restore live in
 * ``useSessionBootstrap`` (``loadSession`` runs *before* ``connectStream``
 * so replayed mid-turn state is not wiped).
 *
 * Store reads are small selectors (``useChatSessionState`` is one shallow
 * selector of primitives): returning a freshly-built object on every render
 * would loop.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { cn } from '@/lib/utils'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { useNavigate } from '@tanstack/react-router'
import { useFileRefOpener } from './useFileRefOpener'
import { ModelSetupCard } from '../NewSession/ModelSetupCard'
import { OnboardForm } from '../onboard/LazyOnboardForm'
import { SkillForm } from '../onboard/LazySkillForm'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { startNewSession } from '@/lib/new-session'
import { Sidebar } from '../Sidebar'
import { useNextNeedsYouShortcut } from '../Sidebar/useNextNeedsYouShortcut'
import { useHealthQuery } from '@/queries'
import { useActiveSessionsQuery } from '@/queries/useSessionsQuery'
import { needsYouSessions } from '@/lib/active-sessions'
import { isChatWorkspacePath, useChatWorkspace, useCheckoutLabel, useWorkspaceHasGit } from '@/queries/useChatWorkspace'
import { useAgentStore } from '@/stores/useAgentStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen, paletteKeyOf, palettePageOf, quickOpenQueryOf } from '@/stores/overlay-state'
import { useReportShownChat } from './useReportShownChat'
import { useStartInComposer, useStrandedFocusGuard } from '@/hooks/use-dock-focus'
import { previewsAvailable } from '@/api/preview'
import { useChatPreview } from './useChatPreview'
import { useChatPlanComments } from './useChatPlanComments'
import { useDockCover } from './useDockCover'
import { usePlanTabShown } from '../PlanReview/plan-surface'
import { useSessionLinks } from './useSessionLinks'
import { keyProblem } from '@/lib/model-readiness'
import { useLeadModel } from './useLeadModel'
import { useChatSessionState } from './useChatSessionState'
import { useSessionWork } from './useSessionWork'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useFileRefsQuery } from '@/queries/useFileRefsQuery'
import { useIsMobile } from '@/hooks/use-mobile'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useFocusRegions } from '@/hooks/use-focus-regions'
import { usePlatform } from '@/hooks/use-platform'
import { useTauriDrag } from '@/hooks/use-tauri-drag'
import { type InputComposerHandle } from '../InputComposer'
import { useRunSettings } from '../composer/useRunSettings'
import { ViewErrorBoundary } from '../ViewErrorBoundary'
import { lazySurface } from '@/lib/lazy-surface'
import { stagePanelClass } from '../stage/StageLayout'
import { workspaceLabel } from '@/utils/workspace'
import type { ContentBlock } from '@/api/types'
import { ConnectionBanner } from '@/components/ConnectionBanner'
import { AgentChatHeader, ChatHeaderLead } from './AgentChatHeader'
import { CanvasButton } from './CanvasButton'
import { CanvasCoverLead } from './CanvasCoverLead'
import { PluginStatusChips } from '../plugins/PluginStatusChips'
import { useDashboardToggle } from '../Dashboard/useDashboardToggle'
import { ChatFrame, type PhoneStackState } from './ChatFrame'
import { ChatComposer } from './ChatComposer'
import { useTitlePending } from './ChatPlaceholders'
import { ChatBody } from './ChatBody'
import { AgentChatPanels } from './AgentChatPanels'
import { ProviderSetupNotice } from './ProviderSetupNotice'
import { useKeyProblem } from './useKeyProblem'
import { useFolderMissing } from './useFolderMissing'
import { takeQuietOpen } from '@/lib/quiet-open'
import { retryLatestPrompt } from './retryPrompt'
import { useDragDrop } from './useDragDrop'
import { useOverlayState } from './useOverlayState'
import { useSessionBootstrap } from './useSessionBootstrap'
import { useDraftHandoff } from './useDraftHandoff'
import { useSlashCommands } from './useSlashCommands'
import { useCommandPalette } from './useCommandPalette'
import { composerHistoryPrompts } from './helpers'
import { useReturnQueuedAfterFailure } from './heldMessages'

// The review dock is closed on the first screen of most visits; it loads
// while the app is idle after startup (`lazySurface`), so it still opens at once.
const WorkspacePanel = lazySurface(() => import('../WorkspacePanel'), 'WorkspacePanel')
// Shown once, after first setup: kept out of the startup bundle.
const GettingStartedCard = lazySurface(() => import('../NewSession/GettingStartedCard'), 'GettingStartedCard')
const UsageProfileCard = lazySurface(() => import('../NewSession/UsageProfileCard'), 'UsageProfileCard')
const TranscriptFind = lazySurface(() => import('@/components/TranscriptFind'), 'TranscriptFind')
const MissingFolderBanner = lazySurface(() => import('./MissingFolderBanner'), 'MissingFolderBanner')
const DashboardView = lazySurface(() => import('../Dashboard/DashboardView'), 'DashboardView')

const EMPTY_BLOCKS: ContentBlock[] = []

interface AgentChatViewProps {
  sessionId?: string
  workspace?: string | null
  sessionLoading?: boolean
  /** No session named, and the workspace to open is still being looked up. */
  workspaceComing?: boolean
  /** The URL names a session the server does not have. */
  sessionNotFound?: boolean
  /**
   * A phone: the screen is a navigation stack, Servers under Sessions (the
   * sidebar as a page) with this chat pushed over it. ``atSessions``: the
   * chat is not on top (Sessions or Servers is). ``onBack``: up to Sessions
   * (‹, the edge swipe, Android Back).
   */
  phoneStack?: PhoneStackState
  /** /dashboard (desktop and tablet): the Dashboard takes the chat's place; the chat stays mounted under it. */
  dashboard?: boolean
}

export function AgentChatView({ sessionId, workspace = null, sessionLoading = false, workspaceComing = false, sessionNotFound = false, phoneStack, dashboard = false }: AgentChatViewProps) {
  const navigate = useNavigate()
  // Opened while the server is down, nothing loaded, so no workspace is known:
  // say so instead of asking for a workspace.
  const serverDown = useHealthQuery().isError
  const openSettings = useSettingsStore((s) => s.openSettings)
  const isMobile = useIsMobile()
  const isPhone = useIsPhone()
  const { isMacOverlay } = usePlatform()
  const storeWorkspace = useAgentStore((s) => s._workspace)
  const effectiveWorkspace = workspace || storeWorkspace
  // Chat sessions run on the same screen as project workspaces but the root is
  // not a repository: labels read "Chat" and the dock has no Git tab.
  const chatWorkspace = useChatWorkspace()
  const isChatWorkspace = isChatWorkspacePath(effectiveWorkspace, chatWorkspace)
  // Where you are decides: no Changes view, key or command in Chat or in a
  // folder without Git.
  const workspaceGit = useWorkspaceHasGit(effectiveWorkspace)
  const canOpenGit = !isChatWorkspace && workspaceGit !== false
  const workspaceName = effectiveWorkspace ? workspaceLabel(effectiveWorkspace, chatWorkspace) : ''
  // The header names a worktree by its repository too: "openagentd (fix-login)".
  const headerLabel = useCheckoutLabel(workspace)
  // Manual drag pattern: a mousedown handler that only starts a drag
  // when the user pressed on the bare header, not on a child button.
  // The hook returns `{}` outside Tauri so the spread is a no-op in
  // browsers. See ``useTauriDrag`` for details.
  const dragHandlers = useTauriDrag()
  const inputRef = useRef<InputComposerHandle>(null)
  // Handing focus back from the dock must not summon a collapsed composer.
  const returnFocusToComposer = useCallback(() => inputRef.current?.focus?.({ expand: false }), [])

  const [fileRefsEnabled, setFileRefsEnabled] = useState(false)

  const { isDraggingFile, handleDragEnter, handleDragLeave, handleDragOver, handleDrop } = useDragDrop(inputRef)

  const storeState = useChatSessionState()

  const {
    connectStream,
    loadAgentStatus,
    loadSession,
    catchUpLiveTurn,
    beginResolvedSession,
    consumeResolvedSessionReady,
    setupRequired,
    dismissSetupRequired,

    isAgentWorking,
    sessionId: sessionIdState,
    parentSessionId,
    sessionTitle,
    sessionSentFrom,
    sessionModel,

    leadRevertedCount,
    leadRevertedMessages,
    revertKeepsFiles,
    leadHasVisibleBlocks,
    leadHasLiveBlocks,
    leadPromptTokens,
    leadCompletionTokens,
    leadCachedTokens,
    leadCachedPercent,
    sessionCostUsd,
  } = storeState

  // Utility modal state lives in useUIStore so only one can be open at a time.
  const schedulerOpen = useUIStore((s) => isOverlayOpen(s, 'scheduler'))
  const paletteOpen = useUIStore((s) => isOverlayOpen(s, 'palette'))
  const palettePage = useUIStore((s) => palettePageOf(s.uiOverlay))
  const paletteKey = useUIStore((s) => paletteKeyOf(s.uiOverlay))
  const quickOpenOpen = useUIStore((s) => isOverlayOpen(s, 'quickOpen'))
  const quickOpenQuery = useUIStore((s) => quickOpenQueryOf(s.uiOverlay))
  const toggleScheduler = useUIStore((s) => s.toggleScheduler)
  const toggleRunPicker = useUIStore((s) => s.toggleRunPicker)
  const togglePalette = useUIStore((s) => s.togglePalette)
  const toggleQuickOpen = useUIStore((s) => s.toggleQuickOpen)
  const closeScheduler = useUIStore((s) => s.closeScheduler)
  const closePalette = useUIStore((s) => s.closePalette)
  const closeQuickOpen = useUIStore((s) => s.closeQuickOpen)

  const {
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
    handleOpenAttachment,
    handleOpenPreview,
    dockActiveView,
    setDockActiveView,
    dockViewsEnabled,
    sidebarCollapsed,
    setSidebarCollapsed,
    sidebarDrawer,
    sidebarDrawerOpen,
    setSidebarDrawerOpen,
    openWorkspaceDialogKey,
    searchSessionsKey,
    handleWorkspaceFiles,
    handleOpenGit,
    handleOpenHistory,
    handleSidebarToggle,
    handleOpenWorkspaceDialog,
    handleFileSelect,
    handleMentionFileOpen,
    handleFileRefOpen,
    handleDiffOpen,
    handleToggleRunPicker,
    handleToggleScheduler,
    handleTogglePalette,
    handleSwitchModel,
    handleToggleQuickOpen,
    handleOpenPlan,
    handleOpenSideQuestions,
    handleOpenResult,
    handleOpenTerminal,
    edgeSwipeHandlers, canvasBackHandlers,
  } = useOverlayState({
    isMobile,
    phoneStack,
    workspace,
    toggleScheduler,
    toggleRunPicker,
    togglePalette,
    toggleQuickOpen,
  })
  // F6 / ⇧F6 walk the window's areas; phones have no keyboard areas.
  useFocusRegions(!isMobile)

  const { handleOpenSession, handleOpenLead } = useSessionLinks(parentSessionId)

  const leadBlocks = useAgentStore((s) => (
    s.leadName ? s.agentStreams[s.leadName]?.blocks ?? EMPTY_BLOCKS : EMPTY_BLOCKS
  ))
  const historyPrompts = useMemo(() => composerHistoryPrompts(leadBlocks), [leadBlocks])

  const {
    plan,
    planAwaitingReview,
    paletteGoal,
  } = useSessionWork({ sessionId: sessionIdState, workspace, handleOpenResult })

  const agentWorkspace = workspace
  const hasWorkspace = Boolean(workspace)
  const folderMissing = useFolderMissing(sessionId ? workspace : null)
  const isSessionLoading = sessionLoading
  const titlePending = useTitlePending(sessionId, sessionTitle, sessionNotFound, isSessionLoading)
  const {
    providersData,
    agentRegistryLoading,
    leadAgent,
    leadCapabilities,
    modelReady,
    needsModelSetup,
    summaryTriggerTokens,
  } = useLeadModel(workspace, sessionModel)
  // Workspace file/folder list for the InputComposer's @-mention picker.
  // Fetched lazily once a workspace is attached.
  const { refs: fileRefs } = useFileRefsQuery({
    workspace,
    enabled: fileRefsEnabled && Boolean(workspace),
  })

  const headerTokens = {
    input: leadPromptTokens,
    output: leadCompletionTokens,
    cached: leadCachedTokens,
    cachedPercent: leadCachedPercent,
    trigger: summaryTriggerTokens,
    pulsing: isAgentWorking,
  }

  const {
    handleNewSession,
    handleDraftValueChange,
    handleAddFileComment,
    handleComposerMount,
  } = useSessionBootstrap({
    sessionId,
    workspace,
    chatWorkspace,
    agentWorkspace,
    hasWorkspace,
    isSessionLoading,
    isMobile,
    paletteOpen,
    sessionTitle,
    isAgentWorking,
    inputRef,
    navigate,
    connectStream,
    loadAgentStatus,
    loadSession,
    catchUpLiveTurn,
    beginResolvedSession,
    consumeResolvedSessionReady,
  })

  // A new-session draft (`/?workspace=`): nothing saved yet, so the
  // new-session screen shows until the first message starts the turn.
  const isDraft = !sessionId && Boolean(workspace) && !sessionIdState && !isAgentWorking && !leadHasVisibleBlocks && !leadHasLiveBlocks
  // A chat already on screen stays through a switch: the loading states
  // below take the whole pane only when there is nothing to keep showing.
  const chatOnScreen = Boolean(sessionIdState) || leadHasVisibleBlocks
  // Desktop centers the composer in the draft screen; phones keep it docked.
  const composerInline = isDraft && !isMobile
  // The first message carries the draft into its chat as one motion.
  const reducedMotion = useReducedMotion() ?? false
  const draftHandoff = useDraftHandoff({ isDraft, sessionId, reducedMotion })
  const handleSelectDraftWorkspace = useCallback((path: string) => {
    startNewSession({ navigate, workspace: path, current: { sessionId, workspace }, replace: true })
  }, [navigate, sessionId, workspace])
  // From outside the shell (a key, Settings → About): on a phone the Sessions
  // screen covers the chat, so its draft changes nothing on screen; push a
  // fresh one, as the screen's own New session does.
  const handleNewSessionFromOutside = useCallback(() => {
    if (phoneStack?.atSessions && workspace) startNewSession({ navigate, workspace })
    else handleNewSession()
  }, [handleNewSession, navigate, phoneStack?.atSessions, workspace])

  // ── Commands / shortcuts ───────────────────────────────────────────────────

  // ⌘F from the chat: find in the transcript on screen; a new session or a
  // switch closes it.
  const [findOpen, setFindOpen] = useState(false)
  const handleFindInSession = useCallback(() => setFindOpen(true), [])
  const closeFind = useCallback(() => {
    setFindOpen(false)
    returnFocusToComposer()
  }, [returnFocusToComposer])
  useEffect(() => {
    setFindOpen(false)
  }, [sessionIdState])

  const {
    handleOpenNewPreview,
    handleSendPreviewComments,
    handleSendPreviewText,
    handleDesignFeedbackRemoved,
  } = useChatPreview({ workspace, isMobile, inputRef, setWorkspacePanel, handleOpenPreview })

  const {
    handleSendPlanComments,
    handlePostPlanComments,
    handlePlanCommentsRemoved,
    handlePlanCommentsChange,
  } = useChatPlanComments({ workspace, isMobile, inputRef, setWorkspacePanel })

  const {
    slashCommands,
    snippetCommands,
    handleSlashCommand,
    handleSnippetCommand,
    expandUserCommand,
    openFormFor,
  } = useSlashCommands({
    agentWorkspace,
    inputRef,
    handleNewSession,
    isAgentWorking,
    revertedCount: leadRevertedCount,
    hasVisibleMessages: leadHasVisibleBlocks,
    hasLiveMessages: leadHasLiveBlocks,
    isChat: isChatWorkspace,
    hasConnectors: (leadAgent?.mcp_servers?.length ?? 0) > 0,
    onOpenSideQuestions: handleOpenSideQuestions,
  })

  useReturnQueuedAfterFailure({ sessionId: sessionIdState, composerRef: inputRef })
  useReportShownChat(sessionIdState, !dashboard && !phoneStack?.atSessions && sessionIdState === sessionId)
  useNextNeedsYouShortcut()

  const {
    paletteCommands,
    quickOpenWorkspaceFiles,
    quickOpenFilesTruncated,
    quickOpenFilesLoading,
    handleQuickOpenFileOpen,
  } = useCommandPalette({
    workspace,
    paletteOpen,
    quickOpenOpen,
    sessionIdState,
    workspacePanelOpen: workspacePanel !== null,
    handleNewSession: handleNewSessionFromOutside,
    handleWorkspaceFiles,
    handleOpenGit: workspace && canOpenGit ? handleOpenGit : undefined,
    handleOpenHistory: workspace && canOpenGit ? handleOpenHistory : undefined,
    handleSidebarToggle,
    handleToggleRunPicker,
    handleTogglePalette,
    handleToggleQuickOpen,
    handleToggleScheduler,
    handleOpenTerminal,
    handleFindInSession: sessionIdState ? handleFindInSession : undefined,
    handleOpenPlan,
    hasPlan: Boolean(plan),
    planAwaitingReview,
    handleOpenPreview: workspace && previewsAvailable() ? handleOpenNewPreview : undefined,
    handleOpenSideQuestions,
    goal: paletteGoal,
    setFileViewer,
    setFileOpenKey,
    setWorkspacePanel,
  })

  const {
    centerRef,
    dockOpen,
    dockKept,
    dockSlidesIn,
    chatCoveredByDock,
    backToChat,
  } = useDockCover({ workspace, workspacePanel, isMobile, returnFocusToComposer, closeDock: () => setWorkspacePanel(null) })
  // A plan review answers only in the Plan tab; while the tab is on screen
  // the composer's strip steps aside (PlanReview/plan-surface). A phone's
  // canvas is a page of its own, so the strip stays there.
  usePlanTabShown(!isMobile && dockViewsEnabled && workspacePanel !== null && dockActiveView === 'plan')
  // What the chat is called where the canvas stands in for it (its covering strip, a phone's canvas page).
  // Over the Dashboard, "‹" goes back to the Dashboard.
  const chatTitle = dashboard ? 'Dashboard' : sessionTitle || (sessionIdState ? 'Untitled session' : 'New session')
  // A desktop app always has a focused control: never leave focus on
  // <body>, and start in the composer once a session is on screen (with a
  // mouse or trackpad; a touch tablet waits for a tap, see useStartInComposer).
  useStrandedFocusGuard(!isMobile, returnFocusToComposer)
  useStartInComposer(!isMobile && !isSessionLoading, sessionIdState, returnFocusToComposer, takeQuietOpen)

  // A new session's setup card asks for a provider that is not connected, and
  // a chat's stopped run says that its key was rejected: the strip says the rest.
  const problem = keyProblem(providersData?.providers, modelReady)
  const saidElsewhere = isDraft ? !problem?.rejected : problem?.rejected
  const keyTrouble = saidElsewhere ? null : problem
  // Right after the setup card connects a model: the optional read-only step.
  const gettingStartedOffered = useGettingStartedStore((s) => s.offered)
  const usageProfileFirst = useGettingStartedStore((s) => s.profile)
  const openModels = useCallback(() => openSettings('models'), [openSettings])
  const chooseModel = useCallback(() => { if (!isOverlayOpen(useUIStore.getState(), 'runPicker')) handleToggleRunPicker() }, [handleToggleRunPicker])
  useKeyProblem(keyTrouble, { onFix: openModels, onChooseModel: chooseModel })

  const handleRetry = useCallback(() => {
    if (effectiveWorkspace) void retryLatestPrompt(effectiveWorkspace)
  }, [effectiveWorkspace])

  const fileRefOpener = useFileRefOpener(workspace, dockViewsEnabled, { handleFileRefOpen, handleDiffOpen, handleOpenPreview, handleOpenAttachment })

  // How the next message runs, for the run deck under the composer.
  const runSettings = useRunSettings(workspace)

  // The docked composer's tray carries the jump-to-latest chip. With no
  // composer (no workspace yet) the chip stays in the transcript. The message
  // queue is always in the transcript.
  const composerHoldsTray = Boolean(workspace)

  // One composer element: inside the new-session screen while that is
  // centered, else docked at the bottom of the chat column. While a switch
  // looks up the next session's workspace, the composer stays (disabled)
  // instead of unmounting; sending needs `workspace` itself.
  const composerElement = workspace || (isSessionLoading && chatOnScreen && storeWorkspace) ? (
    <ChatComposer
      composerRef={inputRef}
      placement={composerInline ? 'inline' : 'docked'}
      draftHandoff={draftHandoff}
      workspace={workspace}
      sessionId={sessionIdState}
      isDraft={isDraft}
      isSessionLoading={isSessionLoading}
      isAgentWorking={isAgentWorking}
      isPhone={isPhone}
      serverDown={serverDown}
      modelReady={modelReady}
      capabilities={leadCapabilities}
      slashCommands={slashCommands}
      snippetCommands={snippetCommands}
      onSlashCommand={handleSlashCommand}
      onSnippetCommand={handleSnippetCommand}
      expandUserCommand={expandUserCommand}
      openFormFor={openFormFor}
      historyPrompts={historyPrompts}
      onDesignFeedbackRemoved={handleDesignFeedbackRemoved}
      onPlanCommentsRemoved={handlePlanCommentsRemoved}
      onPlanCommentsChange={handlePlanCommentsChange}
      onValueChange={handleDraftValueChange}
      onMount={handleComposerMount}
      fileRefs={fileRefs}
      onFileRefsNeeded={() => setFileRefsEnabled(true)}
      revertedCount={leadRevertedCount}
      revertedMessages={leadRevertedMessages}
      revertKeptFiles={revertKeepsFiles}
      runSettings={runSettings}
      tokens={headerTokens}
      sessionCostUsd={sessionCostUsd}
      hasVisibleBlocks={leadHasVisibleBlocks}
      hasLiveBlocks={leadHasLiveBlocks}
      sentFrom={sessionSentFrom}
      parentSessionId={parentSessionId}
      onOpenLead={handleOpenLead}
      onOpenSession={handleOpenSession}
      onOpenSideQuestions={handleOpenSideQuestions}
      sideQuestionsInDock={dockViewsEnabled}
      sideQuestionsTabShown={dockViewsEnabled && workspacePanel !== null && dockActiveView === 'btw'}
      onRetry={handleRetry}
      onSwitchModel={handleSwitchModel}
    />
  ) : null

  // Desktop: the stage (StageLayout), with the header inside the chat panel.
  const stage = !isMobile && !phoneStack
  // The header's sidebar buttons fold in as the sidebar slides away, and out
  // as it slides back, in step with the chat panel's edge.
  const sidebarShown = stage && (sidebarDrawer ? sidebarDrawerOpen : !sidebarCollapsed)
  const needsYouCount = needsYouSessions(useActiveSessionsQuery().data).length
  // Where ⌘E goes back to from the Dashboard: this session or its draft.
  const switchChat = sessionIdState ? { sessionId: sessionIdState } : workspace ? { draft: workspace } : null
  useDashboardToggle({ view: dashboard ? 'dashboard' : 'session', chat: switchChat, enabled: !isPhone })
  const chatHeader = (
    <AgentChatHeader
      dragHandlers={dragHandlers}
      isMacOverlay={isMacOverlay}
      isMobile={isMobile}
      sidebarShown={sidebarShown}
      onSearch={handleTogglePalette}
      onNewChat={handleNewSession}
      needsYouCount={needsYouCount}
      parentSessionId={parentSessionId}
      onOpenParent={handleOpenLead}
      sentFrom={sessionSentFrom}
      onOpenSession={handleOpenSession}
      workspace={workspace}
      chatWorkspace={chatWorkspace}
      workspaceTitle={headerLabel?.workspace}
      checkoutName={headerLabel?.checkout}
      sessionTitle={sessionTitle}
      titlePending={titlePending}
      onSidebarToggle={handleSidebarToggle}
      onBack={phoneStack?.onBack}
      backLabel={phoneStack?.backLabel}
      sessionId={sessionIdState}
      workspacePanel={workspacePanel}
      onWorkspaceFiles={handleWorkspaceFiles}
      pluginStatus={<PluginStatusChips workspace={workspace ?? null} sessionId={sessionIdState ?? null} />}
    />
  )

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    // h-dvh handles iOS Safari's dynamic toolbar.
    <div
      className={cn('mobile-safe-shell mobile-viewport flex h-dvh flex-col', stage ? 'bg-(--bg-stage)' : 'bg-(--bg-page)')}
      data-chat-shell=""
      {...edgeSwipeHandlers}
      // Files dropped anywhere in the window (header, sidebar, dock) attach
      // to the composer, so this opts the whole shell out of the stray-drop
      // guard (usePreventStrayFileDrop). While the dock covers the chat the
      // composer is inert, so drops fall back to the guard.
      data-file-drop-zone={chatCoveredByDock ? undefined : ''}
      // Where the files would go lights up: the message box (index.css).
      data-dragging-files={isDraggingFile ? '' : undefined}
      onDragEnter={chatCoveredByDock ? undefined : handleDragEnter}
      onDragOver={chatCoveredByDock ? undefined : handleDragOver}
      onDragLeave={chatCoveredByDock ? undefined : handleDragLeave}
      onDrop={chatCoveredByDock ? undefined : handleDrop}
    >
      <ChatFrame
        phoneStack={phoneStack}
        // The Review panel and a file sheet cover the chat on a phone, and
        // close by their own swipe and Back first.
        backEnabled={workspacePanel === null && fileViewer === null}
        header={chatHeader}
        stage={stage}
        dragHandlers={dragHandlers}
        // Beside the chat on desktop. A narrow window's drawer is
        // position:fixed and takes no room; a phone's is the Sessions screen.
        sidebar={<ViewErrorBoundary resetKey={sessionIdState}><Sidebar
            currentSessionId={dashboard ? undefined : sessionIdState || undefined}
            workspace={workspace}
            draftWorkspace={sessionId ? null : workspace}
            onNewSession={handleNewSession}
            onCollapse={() => (sidebarDrawer ? setSidebarDrawerOpen(false) : setSidebarCollapsed(true))}
            openWorkspaceDialogKey={openWorkspaceDialogKey}
            searchSessionsKey={searchSessionsKey}
            desktopCollapsed={sidebarDrawer ? !sidebarDrawerOpen : sidebarCollapsed}
            drawer={sidebarDrawer}
            dockOpen={Boolean(workspace) && workspacePanel !== null}
            page={Boolean(phoneStack)}
            mobileOpen={phoneStack ? phoneStack.atSessions : mobileSidebarOpen}
            onOpenPalette={handleTogglePalette}
            onOpenScheduler={handleToggleScheduler}
            onOpenServers={phoneStack?.onBackToServers}
            dragHandlers={dragHandlers}
            dashboard={dashboard}
            onMobileClose={() => { setMobileSidebarOpen(false); setSidebarDrawerOpen(false) }}
          />
        </ViewErrorBoundary>}
      >
        {/* A crash in the chat or the canvas shows in their place. */}
        <ViewErrorBoundary resetKey={sessionIdState}>
        <div ref={centerRef} data-workbench-center="" className="relative flex min-w-0 flex-1 overflow-hidden">
        {dashboard && (
          <section id="main" aria-label="Dashboard" className={cn('relative flex min-w-0 flex-1 flex-col overflow-hidden bg-(--bg-page)', stage && stagePanelClass)} data-stage-panel={stage ? '' : undefined} inert={chatCoveredByDock}>
            <DashboardView
              dragHandlers={dragHandlers}
              selectable={isMacOverlay}
              chat={switchChat}
              canvasReady={Boolean(workspace)}
              canvasOpen={workspacePanel !== null}
              onOpenCanvas={(view) => (view === 'plan' ? handleOpenPlan : handleOpenGit)()}
              onCloseCanvas={() => setWorkspacePanel(null)}
              lead={stage ? (
                <ChatHeaderLead
                  sidebarShown={sidebarShown}
                  isMacOverlay={isMacOverlay}
                  onSidebarToggle={handleSidebarToggle}
                  onSearch={handleTogglePalette}
                  onNewChat={handleNewSession}
                  needsYouCount={needsYouCount}
                  altKey={false}
                />
              ) : null}
            />
          </section>
        )}
        <main
          id={dashboard ? undefined : 'main'}
          className={cn('relative flex min-w-0 flex-1 flex-col overflow-hidden', stage && stagePanelClass, dashboard && 'hidden')}
          data-stage-panel={stage ? '' : undefined}
          inert={chatCoveredByDock}
          aria-hidden={chatCoveredByDock || undefined}
          // The shell above handles the drop; the chat column stays a marked
          // drop zone so it is never mistaken for a stray drop target.
          data-file-drop-zone
        >
        {stage && chatHeader}
        <ConnectionBanner retry={!(!effectiveWorkspace && !isSessionLoading && serverDown)} />
        {findOpen && !isMobile && <TranscriptFind onClose={closeFind} />}
        {/* The draft screen carries its own setup card instead; a chat whose
            provider went away says so in the strip (useKeyProblem). */}
        {!isDraft && !keyTrouble && (
          <ProviderSetupNotice
            setupMessage={setupRequired?.message ?? null}
            hasConfiguredProvider={!needsModelSetup}
            onOpenProviders={() => openSettings('models')}
            onChooseModel={() => { if (!isOverlayOpen(useUIStore.getState(), 'runPicker')) handleToggleRunPicker() }}
            onDismiss={dismissSetupRequired}
          />
        )}
        {sessionId && workspace && folderMissing && (
          <MissingFolderBanner workspace={workspace} onOpenFolder={handleOpenWorkspaceDialog} />
        )}
        <ChatBody
          sessionNotFound={sessionNotFound}
          workspace={workspace}
          effectiveWorkspace={effectiveWorkspace}
          isSessionLoading={isSessionLoading}
          chatOnScreen={chatOnScreen}
          isChatWorkspace={isChatWorkspace}
          chatWorkspace={chatWorkspace}
          workspaceName={workspaceName}
          agentRegistryLoading={agentRegistryLoading}
          serverDown={serverDown}
          workspaceComing={workspaceComing}
          openingWithComposer={!composerElement && !composerInline}
          isDraft={isDraft}
          inlineComposer={composerInline ? composerElement : null}
          setup={(modelReady.status === 'needs-model' || modelReady.status === 'needs-provider') && providersData ? (
            <ModelSetupCard
              key={modelReady.status === 'needs-provider' ? modelReady.provider.id : 'needs-model'}
              readiness={modelReady}
              providers={providersData.providers}
              onOpenProviders={() => openSettings('models')}
            />
          ) : modelReady.status === 'ready' && gettingStartedOffered ? (usageProfileFirst ? <UsageProfileCard /> : <GettingStartedCard />) : null}
          isMobile={isMobile}
          isPhone={isPhone}
          onSelectWorkspace={handleSelectDraftWorkspace}
          onOpenFolder={handleOpenWorkspaceDialog}
          draftHandoff={draftHandoff}
          reducedMotion={reducedMotion}
          activeView={{
            onMentionFileOpen: handleMentionFileOpen,
            onOpenSession: handleOpenSession,
            fileRefOpener,
            onRetry: handleRetry,
            onSwitchModel: handleSwitchModel,
            jumpToLatestInComposer: composerHoldsTray,
          }}
        />

        {composerInline ? null : composerElement}
        </main>
        {/* Review dock — only with a workspace attached.
            Desktop: in-flow sibling sized as a ratio of this center region,
            or an overlay across it when maximized / the window is narrow.
            Mobile: fixed full-screen overlay from the right. */}
        <AnimatePresence initial={false}>
          {workspace && (dockOpen || dockKept) && (
            <WorkspacePanel
              key="review-dock"
              workspace={workspace}
              open={dockOpen}
              slideIn={dockSlidesIn}
              chatWorkspace={isChatWorkspace}
              mobile={isMobile}
              centerRef={centerRef}
              selectedFilePath={fileViewer?.path ?? null}
              selectedFileInfo={fileViewer}
              selectedFileOpenKey={fileOpenKey}
              terminalOpenKey={terminalOpenKey}
              terminalRunRequest={terminalRunRequest}
              viewRequest={dockViewRequest}
              diffRequest={dockDiffRequest}
              previewRequest={dockPreviewRequest}
              attachmentRequest={dockAttachmentRequest}
              launcherFocusKey={dockLauncherFocusKey}
              onRequestHandled={onDockRequestHandled}
              onSendPreviewComments={handleSendPreviewComments}
              onSendPreviewText={handleSendPreviewText}
              // Reply in chat from a plan beside the Dashboard opens its session first.
              onSendPlanComments={dashboard && sessionIdState ? (handoff) => { void navigate({ to: '/$sessionId', params: { sessionId: sessionIdState } }).then(() => handleSendPlanComments(handoff)) } : handleSendPlanComments}
              onPostPlanComments={handlePostPlanComments}
              onActiveViewChange={setDockActiveView}
              sessionId={sessionIdState}
              plan={plan}
              onFileSelect={handleFileSelect}
              onAddComment={handleAddFileComment}
              onRequestClose={() => setWorkspacePanel(null)}
              chatTitle={chatTitle}
              dragHandlers={dragHandlers}
              phoneBackHandlers={canvasBackHandlers}
              // Covering the chat, the canvas owns the panel and its strip is
              // the one header: the chat header's lead (traffic lights' room,
              // sidebar buttons) moves onto it, then "‹ chat title" with the
              // chat's state. The whole strip drags the window (DockTabBar).
              coverLead={stage ? (
                <CanvasCoverLead
                  isMacOverlay={isMacOverlay}
                  sidebarShown={sidebarShown}
                  onSidebarToggle={handleSidebarToggle}
                  onSearch={handleTogglePalette}
                  onNewChat={handleNewSession}
                  needsYouCount={needsYouCount}
                  chatTitle={chatTitle}
                  onBackToChat={backToChat}
                />
              ) : undefined}
            />
          )}
        </AnimatePresence>
        {stage && workspace && (dockOpen || !dashboard) && (
          <CanvasButton open={dockOpen} onToggle={handleWorkspaceFiles} workspace={workspace} isChat={isChatWorkspace} />
        )}
        </div>
        </ViewErrorBoundary>
      </ChatFrame>

      <AgentChatPanels
        schedulerOpen={schedulerOpen}
        onCloseScheduler={closeScheduler}
        showPalette={paletteOpen}
        palettePage={palettePage}
        paletteKey={paletteKey}
        paletteCommands={paletteCommands}
        sessionId={sessionIdState}
        quickOpenOpen={quickOpenOpen}
        quickOpenQuery={quickOpenQuery}
        quickOpenWorkspaceFiles={quickOpenWorkspaceFiles}
        quickOpenFilesTruncated={quickOpenFilesTruncated}
        quickOpenFilesLoading={quickOpenFilesLoading}
        onQuickOpenFileOpen={workspace ? handleQuickOpenFileOpen : undefined}
        onClosePalette={closePalette}
        onCloseQuickOpen={closeQuickOpen}
      />
      <OnboardForm workspace={agentWorkspace ?? ''} />
      <SkillForm workspace={agentWorkspace ?? ''} />
    </div>
  )
}
