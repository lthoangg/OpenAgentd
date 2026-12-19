/**
 * useCommandPalette — Command palette assembly, workspace file search,
 * view-mode cycling, and the window-level keyboard shortcut map.
 *
 * These are grouped together because most of the shortcut handlers (view
 * cycling, palette toggle, workspace files, sidebar toggle, terminal) are
 * *also* the actions the palette lists as commands — keeping them in one
 * hook avoids threading the same dozen callbacks through two separate
 * places in the shell.
 */
import { useCallback, useEffect, useMemo } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  WORKSPACE_FILES_STALE_MS,
  workspaceFileListQueryOptions,
} from '@/queries/workspace-files'
import { useIsMobile } from '@/hooks/use-mobile'
import { appShortcut, useShortcuts } from '@/lib/keyboard/hooks'
import { PLUGIN_PANEL_SHORTCUTS } from '@/lib/app-shortcuts'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { useSideQuestions } from '@/queries/useSideQuestionsQuery'
import { openTelemetry } from '@/stores/useTelemetryStore'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useUIStore } from '@/stores/useUIStore'
import { isOverlayOpen, runPickerFocusOf } from '@/stores/overlay-state'
import type { WorkspaceFileInfo } from '@/api/types'
import type { UseAgentCommandsGoal } from './useAgentCommands'
import type { Command } from '../CommandPalette'
import { useAgentCommands } from './useAgentCommands'
import { usePaletteSwitchCommands } from './usePaletteSwitchCommands'
import { usePaletteServerCommands } from './usePaletteServerCommands'
import { usePalettePluginCommands } from './usePalettePluginCommands'
import { usePaletteSkillForms } from './usePaletteSkillForms'
import { switchPagePath } from './paletteSwitchCommands'
import { buildDockTabCommands } from './paletteDockTabCommands'
import { usePalettePinCommand } from './usePalettePinCommand'
import { useDockTabListStore } from '../WorkspacePanel/dock-tab-list'
import { requestDockAddMenu } from '../WorkspacePanel/dock-add-menu-request'
import { pluginDockPanels } from '../WorkspacePanel/usePluginDockPanels'
import { openPluginPanel } from '../plugins/open-plugin-panel'

export interface UseCommandPaletteArgs {
  workspace: string | null
  /** ⌘K palette open: its Files group needs the workspace listing. */
  paletteOpen: boolean
  /** ⌘P (Find file) open. */
  quickOpenOpen: boolean
  sessionIdState: string | null
  /** True while the review dock is mounted (``workspacePanel !== null``). */
  workspacePanelOpen: boolean

  handleNewSession: () => void
  handleWorkspaceFiles: () => void
  /** Project workspaces only: opens or shows the dock's Changes tab. */
  handleOpenGit?: () => void
  /** Project workspaces only: opens or shows the dock's History tab. */
  handleOpenHistory?: () => void
  handleSidebarToggle: () => void
  handleToggleRunPicker: () => void
  handleTogglePalette: () => void
  handleToggleQuickOpen: () => void
  handleToggleScheduler: () => void
  /** Open Terminal — the last terminal, or a new shell, in the canvas. */
  handleOpenTerminal: () => void
  /** ⌘\ / ⌘⇧\ — split the Review panel's focused pane right / down (desktop + workspace). */
  /** ⌘F — find in the session; omitted where there is no transcript to search. */
  handleFindInSession?: () => void
  /** Opens the plan; listed once there is one. */
  handleOpenPlan?: () => void
  hasPlan?: boolean
  planAwaitingReview?: boolean
  /** Workspace with a local backend only: opens a web preview tab. */
  handleOpenPreview?: () => void
  /** Shows the session's ``/btw`` side questions (dock tab or composer panel). */
  handleOpenSideQuestions: (sessionId: string) => void
  /** The session's goal, for its palette entries. */
  goal?: UseAgentCommandsGoal

  setFileViewer: Dispatch<SetStateAction<WorkspaceFileInfo | null>>
  setFileOpenKey: Dispatch<SetStateAction<number>>
  setWorkspacePanel: Dispatch<SetStateAction<null | 'changed' | 'files'>>
}

export interface UseCommandPaletteResult {
  paletteCommands: Command[]
  quickOpenWorkspaceFiles: WorkspaceFileInfo[]
  /** The backend listing hit its file cap — surfaced in the palette footer. */
  quickOpenFilesTruncated: boolean
  /** The listing is being fetched for the first time: the palette shows "Loading…". */
  quickOpenFilesLoading: boolean
  /** Opens the pick in the dock, at the lines the query named. */
  handleQuickOpenFileOpen: (file: WorkspaceFileInfo, line?: number, endLine?: number) => void
}

export function useCommandPalette({
  workspace,
  paletteOpen,
  quickOpenOpen,
  sessionIdState,
  workspacePanelOpen,
  handleNewSession,
  handleWorkspaceFiles,
  handleOpenGit,
  handleOpenHistory,
  handleSidebarToggle,
  handleToggleRunPicker,
  handleTogglePalette,
  handleToggleQuickOpen,
  handleToggleScheduler,
  handleOpenTerminal,
  handleFindInSession,
  handleOpenPlan,
  hasPlan,
  planAwaitingReview,
  handleOpenPreview,
  handleOpenSideQuestions: openSideQuestions,
  goal,
  setFileViewer,
  setFileOpenKey,
  setWorkspacePanel,
}: UseCommandPaletteArgs): UseCommandPaletteResult {
  const isMobile = useIsMobile()

  // ⌘⇧D — maximize the review dock over the chat (Zed's panel zoom). Opens
  // the dock first when it is closed. Mobile docks are already full-screen.
  const handleToggleDockMaximized = useCallback(() => {
    if (!workspace || isMobile) return
    const layout = useLayoutStore.getState()
    if (!workspacePanelOpen) {
      setWorkspacePanel('changed')
      layout.setDockMaximized(true)
      return
    }
    layout.toggleDockMaximized()
  }, [workspacePanelOpen, isMobile, setWorkspacePanel, workspace])

  const handleOpenSideQuestions = useMemo(
    () => (sessionIdState ? () => openSideQuestions(sessionIdState) : undefined),
    [sessionIdState, openSideQuestions],
  )

  // The canvas menu's other rows take a key each. A key runs only where its
  // row is listed (``dockOpenItems``): Side questions once the session has
  // one, plugin panels by their place in the menu. The queries are the ones
  // the canvas itself reads, so they share its cache.
  const sideQuestions = useSideQuestions(sessionIdState, { countEnabled: !isMobile && Boolean(workspace), listEnabled: false })
  const hasSideQuestions = sideQuestions.total > 0 || sideQuestions.live !== null
  const { data: pluginContributions } = usePluginContributionsQuery(Boolean(workspace))
  const pluginPanels = useMemo(() => pluginDockPanels(pluginContributions), [pluginContributions])

  const agentCommands = useAgentCommands({
    toggleRunPicker: handleToggleRunPicker,
    toggleScheduler: handleToggleScheduler,
    handleWorkspaceFiles,
    handleOpenGit,
    handleOpenHistory,
    handleSidebarToggle,
    handleNewSession,
    handleOpenTerminal,
    handleToggleDockMaximized: workspace && !isMobile ? handleToggleDockMaximized : undefined,
    handleFindInSession: isMobile ? undefined : handleFindInSession,
    handleOpenPlan,
    hasPlan,
    planAwaitingReview,
    handleOpenPreview,
    handleOpenSideQuestions,
    goal,
  })
  const switchCommands = usePaletteSwitchCommands({ workspace, sessionId: sessionIdState })
  const serverCommands = usePaletteServerCommands()
  const pluginCommands = usePalettePluginCommands({ workspace, sessionId: sessionIdState })
  const skillFormCommands = usePaletteSkillForms(workspace)
  const pinCommand = usePalettePinCommand({ sessionId: sessionIdState, paletteOpen })
  // Switch tab…: the canvas's open tabs; a pick shows the canvas too.
  // Read only while the palette is open, so switching tabs does not
  // re-render the shell.
  const dockTabList = useDockTabListStore((s) => (paletteOpen ? s.list : null))
  const tabCommands = useMemo(() => (workspace
    ? buildDockTabCommands(dockTabList, {
        pick: (id) => {
          useDockTabListStore.getState().list?.activate(id)
          setWorkspacePanel((prev) => prev ?? 'files')
        },
      })
    : []), [workspace, dockTabList, setWorkspacePanel])
  const paletteCommands = useMemo(
    () => [...agentCommands, ...pinCommand, ...tabCommands, ...skillFormCommands, ...pluginCommands, ...switchCommands, ...serverCommands],
    [agentCommands, pinCommand, tabCommands, skillFormCommands, pluginCommands, switchCommands, serverCommands],
  )

  // ── Workspace file search (the palette's Files group, ⌘P's Find file) ──────
  //
  // Fetch the active workspace file listing while either palette is open. We
  // reuse the same query key as the @-mention picker so the two share a cache
  // entry — no extra network request when both are warm.
  const hasQuickOpenWorkspace = Boolean(workspace)
  const filesWanted = (paletteOpen || quickOpenOpen) && hasQuickOpenWorkspace
  const quickOpenQueryOptions = workspaceFileListQueryOptions(workspace ?? '')
  const { data: paletteFilesData, isLoading: paletteFilesLoading } = useQuery<
    { files: WorkspaceFileInfo[]; truncated?: boolean },
    Error,
    { files: WorkspaceFileInfo[]; truncated?: boolean },
    readonly unknown[]
  >({
    // Must cache the *full* response, not a narrowed { files } object — the
    // workspace file tree reads the same entry. See ``workspace-files.ts``.
    ...quickOpenQueryOptions,
    enabled: filesWanted,
    staleTime: WORKSPACE_FILES_STALE_MS,
  })

  const quickOpenWorkspaceFiles = filesWanted ? (paletteFilesData?.files ?? []) : []
  const quickOpenFilesTruncated = filesWanted && Boolean(paletteFilesData?.truncated)
  const quickOpenFilesLoading = filesWanted && paletteFilesLoading

  const handleQuickOpenFileOpen = useCallback((file: WorkspaceFileInfo, line?: number, endLine?: number) => {
    setFileViewer(file)
    setFileOpenKey((k) => k + 1)
    setWorkspacePanel((prev) => prev ?? 'files')
    if (line) useFileRevealStore.getState().reveal(file.path, line, endLine)
  }, [setFileViewer, setFileOpenKey, setWorkspacePanel])

  useEffect(() => {
    window.addEventListener(APP_EVENTS.newSession, handleNewSession)
    return () => window.removeEventListener(APP_EVENTS.newSession, handleNewSession)
  }, [handleNewSession])

  // The shell's shortcut map. Behind a dialog or overlay the dispatcher blocks
  // these (switchers aside), so none of them act on the app underneath.
  useShortcuts([
    appShortcut('newSession', () => { handleNewSession() }),
    appShortcut('openWorkspace', () => { dispatchAppEvent(APP_EVENTS.openWorkspace) }),
    appShortcut('sessionSettings', () => { handleToggleRunPicker() }),
    // The run chip's thinking menu; pressed again while it is open, it closes.
    appShortcut('runThinking', () => {
      const ui = useUIStore.getState()
      if (isOverlayOpen(ui, 'runPicker') && runPickerFocusOf(ui.uiOverlay) === 'thinking') ui.closeRunPicker()
      else ui.openRunPicker('thinking')
    }),
    appShortcut('workspaceFiles', () => { handleWorkspaceFiles() }),
    appShortcut('maximizeDock', () => { handleToggleDockMaximized() }, { enabled: !isMobile && Boolean(workspace) }),
    appShortcut('quickOpen', () => { handleToggleQuickOpen() }, { enabled: !isMobile && hasQuickOpenWorkspace }),
    appShortcut('commandPalette', () => { handleTogglePalette() }, { enabled: !isMobile }),
    appShortcut('switchWorkspace', () => { useUIStore.getState().openPaletteAt(switchPagePath(switchCommands, 'workspaces')) }, { enabled: !isMobile }),
    appShortcut('workspaceSessions', () => { useUIStore.getState().openPaletteAt(switchPagePath(switchCommands, 'sessions')) }, { enabled: !isMobile }),
    // New tab: show the canvas, then its "Open in canvas" menu (``dock-add-menu-request``).
    appShortcut('newTab', () => {
      setWorkspacePanel((prev) => prev ?? 'files')
      requestDockAddMenu()
    }, { enabled: !isMobile && Boolean(workspace) }),
    appShortcut('sidebar', () => { handleSidebarToggle() }),
    appShortcut('searchSessions', () => { dispatchAppEvent(APP_EVENTS.searchSessions) }, { enabled: !isMobile }),
    appShortcut('focusChat', () => {
      // The composer is inert under a maximized dock; restore it first.
      useLayoutStore.getState().setDockMaximized(false)
      window.dispatchEvent(new CustomEvent('focus-chat-input'))
    }),
    // Only from the chat: in a file or a terminal ⌘F stays theirs (and the
    // browser's own Find elsewhere).
    appShortcut('findInSession', () => { handleFindInSession?.() }, {
      enabled: !isMobile && handleFindInSession !== undefined,
      within: () => document.getElementById('main'),
    }),
    appShortcut('openGit', () => { handleOpenGit?.() }, { enabled: handleOpenGit !== undefined }),
    appShortcut('openHistory', () => { handleOpenHistory?.() }, { enabled: handleOpenHistory !== undefined }),
    appShortcut('openSideQuestions', () => { if (sessionIdState) openSideQuestions(sessionIdState) }, { enabled: !isMobile && Boolean(workspace) && Boolean(sessionIdState) && hasSideQuestions }),
    appShortcut('openAutomations', () => { handleToggleScheduler() }, { enabled: Boolean(workspace) }),
    appShortcut('openUsage', () => { openTelemetry() }, { enabled: Boolean(workspace) }),
    appShortcut('openPreview', () => { handleOpenPreview?.() }, { enabled: handleOpenPreview !== undefined }),
    appShortcut('openTerminal', () => { handleOpenTerminal() }, { enabled: Boolean(workspace) }),
    ...PLUGIN_PANEL_SHORTCUTS.map((name, index) => appShortcut(name, () => {
      const panel = pluginPanels[index]
      if (panel) openPluginPanel({ plugin: panel.plugin, panel: panel.panel, title: panel.title, icon: panel.icon })
    }, { enabled: Boolean(workspace) && index < pluginPanels.length })),
  ])

  return {
    paletteCommands,
    quickOpenWorkspaceFiles,
    quickOpenFilesTruncated,
    quickOpenFilesLoading,
    handleQuickOpenFileOpen,
  }
}
