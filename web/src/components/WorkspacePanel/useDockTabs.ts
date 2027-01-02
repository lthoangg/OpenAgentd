/**
 * Tab state for the canvas's one tab strip.
 *
 * Owns which tabs are open and which is active (``dock-strip.ts``); keeps
 * terminal tabs in step with the workspace's shells; remembers the strip per
 * session (``dock-memory.ts``); handles the shell's requests (open a view, a
 * diff, a preview, an attachment, a terminal); and the strip's keys (⌘W,
 * ⌘⇧T, ⌘1–9, ⌃Tab). Opening tabs that need query data
 * (changed files, commits by sha) stays with the dock, which owns those
 * queries.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'

import type { GitCommit, WorkspaceFileInfo } from '@/api/types'
import { type PreviewTarget, previewTargetKey } from '@/api/preview'
import { appShortcut, useAppShortcut, useShortcuts } from '@/lib/keyboard/hooks'
import { DOCK_TAB_SHORTCUTS, NEXT_DOCK_TAB_CHORD, PREV_DOCK_TAB_CHORD, dockTabStepKeys } from '@/lib/app-shortcuts'
import { getPlatform } from '@/hooks/use-platform'
import { takeTerminalShowRequest, useTerminalStore } from '@/stores/useTerminalStore'
import { closedReasonOf, isShellLive } from '@/stores/terminal-state'
import { pluginPanelHandledKey, usePluginPanelStore } from '@/stores/usePluginPanelStore'
import { commandTabHandledKey, useCommandTabStore } from '@/stores/useCommandTabStore'

import type { ChangedFileInfo } from './diff-helpers'
import { isHtmlFile } from '../viewers/file-kind'
import { useDockTabListStore } from './dock-tab-list'
import {
  type AttachmentTabRequest,
  commandTab,
  pluginPanelTab,
  type DiffTabRequest,
  type DockTab,
  type DockView,
  type DockViewRequest,
  type PreviewTabRequest,
  type TerminalRunRequest,
  GIT_VIEWS,
  HISTORY_TAB,
  REVIEW_TAB,
  attachmentTab,
  basename,
  commitTabId,
  diffTabId,
  fileTabId,
  pageFile,
  isViewTab,
  BROWSER_TAB_ID,
  previewTabTitle,
  terminalIdFromTabId,
  terminalTabId,
  viewTab,
} from './dock-tabs'
import type { DockRequestSlot } from './dock-requests-state'
import {
  type DockStrip,
  type OpenTabOptions,
  EMPTY_DOCK_STRIP,
  activateTab,
  closeTabs as closeStripTabs,
  keepTab,
  moveWithinStrip,
  openTab as openStripTab,
  reopenClosedTab,
  stripTabs,
  syncTerminalTabs,
} from './dock-strip'
import { dockMemoryKey, loadDockStrip, saveDockStrip } from './dock-memory'

interface DockTabsOptions {
  workspace: string
  /** Tabs are remembered per session (a draft per workspace). */
  sessionId?: string | null
  /** False while the dock is closed (kept mounted, hidden): its keys are off. */
  open?: boolean
  /** The phone's canvas keeps ended shells available for reconnect. */
  phone?: boolean
  /** Chat, or a folder without Git: there is no Changes or History tab to open or show. */
  noGit: boolean
  /** The session has a plan: only then is a Plan tab in the strip. */
  hasPlan?: boolean
  /** The session has a goal: only then is a Result tab in the strip. */
  hasResult?: boolean
  onFileSelect?: (file: WorkspaceFileInfo | null) => void
  /** A workspace page was asked for as a page: its tab shows that, not its source. */
  onPageOpened?: (path: string) => void
  terminalOpenKey: number
  /** Shell request to run a code block's command in a terminal. */
  terminalRunRequest?: TerminalRunRequest | null
  viewRequest: DockViewRequest | null
  onActiveViewChange?: (view: DockView | null) => void
  diffRequest?: DiffTabRequest | null
  previewRequest?: PreviewTabRequest | null
  /** Shell request to open (or focus) a message attachment's tab. */
  attachmentRequest?: AttachmentTabRequest | null
  /**
   * The dock took a shell request up (its slot and key): the shell stops
   * offering it, so a dock mounted later does not replay it
   * (``dock-requests-state``).
   */
  onRequestHandled?: (slot: DockRequestSlot, key: number) => void
  /** Called after a tab leaves the strip (close button, middle-click, Mod+W). */
  onTabClosed?: (tab: DockTab) => void
  /** Move keyboard focus to a tab's button (after ⌘1–9 / ⌃Tab from the dock). */
  focusTab?: (id: string) => void
  /** Close the dock on Mod+W with no tab open, or when its last shell exits. */
  onCloseDock?: () => void
}

/** A terminal whose shell still runs: closing it asks first. */
function isRunningTerminal(tab: DockTab | undefined): boolean {
  if (tab?.type !== 'terminal') return false
  const meta = useTerminalStore.getState().sessions[tab.termId]
  return meta !== undefined && isShellLive(meta.shellState)
}

/** A terminal with a command running in it: even its × asks first. */
function isBusyTerminal(tab: DockTab | undefined): boolean {
  return isRunningTerminal(tab) && tab?.type === 'terminal' && useTerminalStore.getState().sessions[tab.termId]?.busy === true
}

function focusIsInDock(): boolean {
  return typeof document !== 'undefined' && document.activeElement?.closest('[data-review-dock]') != null
}

/**
 * A request handler that runs once per key. A remount does not replay one
 * the shell has been told was taken up (``onHandled``); ``parentRef`` is for
 * the stores that keep their own record of what was handled.
 */
function useKeyedRequest<T extends { key: number }>(
  request: T | null | undefined,
  parentRef: React.RefObject<number | null> | undefined,
  handle: (request: T) => void,
  onHandled?: (key: number) => void,
) {
  const fallback = useRef<number | null>(0)
  const ref = parentRef ?? fallback
  const latest = useRef(handle)
  latest.current = handle
  const acknowledge = useRef(onHandled)
  acknowledge.current = onHandled
  useEffect(() => {
    if (ref.current === null) ref.current = 0
    if (!request || request.key <= ref.current) return
    ref.current = request.key
    acknowledge.current?.(request.key)
    latest.current(request)
  }, [request, ref])
}

export function useDockTabs({
  workspace,
  sessionId = null,
  open = true,
  phone = false,
  noGit,
  hasPlan = true,
  hasResult = true,
  onFileSelect,
  onPageOpened,
  terminalOpenKey,
  terminalRunRequest,
  viewRequest,
  onActiveViewChange,
  diffRequest,
  previewRequest,
  attachmentRequest,
  onRequestHandled,
  onTabClosed,
  focusTab,
  onCloseDock,
}: DockTabsOptions) {
  // Each session keeps its own strip. A switch shows the next session's (or
  // an empty one); a draft's tabs carry over to the session it becomes.
  const memoryKey = dockMemoryKey(sessionId, workspace)
  const [state, setState] = useState<DockStrip>(() => loadDockStrip(memoryKey) ?? EMPTY_DOCK_STRIP)
  const [stateKey, setStateKey] = useState(memoryKey)
  if (stateKey !== memoryKey) {
    const loaded = loadDockStrip(memoryKey)
    const draftBecameSession = !loaded && stateKey === dockMemoryKey(null, workspace) && sessionId !== null
    setStateKey(memoryKey)
    if (!draftBecameSession) setState(loaded ?? EMPTY_DOCK_STRIP)
  }
  useEffect(() => {
    saveDockStrip(stateKey, state)
  }, [stateKey, state])
  // The workspace this hook shows right now; ``null`` once unmounted.
  const mountedWorkspaceRef = useRef<string | null>(workspace)
  useEffect(() => {
    mountedWorkspaceRef.current = workspace
    return () => {
      mountedWorkspaceRef.current = null
    }
  }, [workspace])
  const terminalMetas = useTerminalStore(
    useShallow((s) =>
      Object.values(s.sessions)
        .filter((meta) => meta.contextKey === workspace)
        .sort((a, b) => a.order - b.order),
    ),
  )
  // Shells the server kept across a reload (or a dropped connection) join the
  // store the first time the panel is open for this workspace.
  useEffect(() => {
    if (open) void useTerminalStore.getState().restoreSessions(workspace)
  }, [open, workspace])
  // A chat workspace is not a repository: no Git tabs in its strip. Plan and
  // Result show only once the session has a plan or a goal (a remembered or
  // requested tab waits, hidden, until then).
  const hidden = useCallback(
    (tab: DockTab) => (noGit && GIT_VIEWS.has(tab.type)) || (!hasPlan && tab.type === 'plan') || (!hasResult && tab.type === 'result'),
    [noGit, hasPlan, hasResult],
  )
  // Shells belong to the workspace: adopt them into whatever tabs are shown.
  useEffect(() => {
    // Only an explicit shell exit closes its tab; a disconnected shell stays
    // in the strip so the user can reconnect.
    const exited = phone ? [] : terminalMetas.filter((meta) => closedReasonOf(meta) === 'exit')
    const exitedIds = new Set(exited.map((meta) => meta.id))
    const remaining = exitedIds.size ? terminalMetas.filter((meta) => !exitedIds.has(meta.id)) : terminalMetas
    // The shell that was in front before a reload comes back in front, but
    // only into a strip the restore is what fills (see ``syncTerminalTabs``).
    const frontBackendId = useTerminalStore.getState().restoredActiveBackendId(workspace)
    const frontId = frontBackendId ? remaining.find((m) => m.backendId === frontBackendId)?.id : undefined
    setState((current) => syncTerminalTabs(current, remaining, frontId))
    for (const meta of exited) useTerminalStore.getState().close(meta.id)
    if (open && exitedIds.size && state.tabs.some((tab) => tab.type === 'terminal' && exitedIds.has(tab.termId))
      && !stripTabs(syncTerminalTabs(state, remaining, frontId)).some((tab) => !hidden(tab))) {
      onCloseDock?.()
    }
  }, [terminalMetas, stateKey, workspace, state, open, phone, onCloseDock, hidden])
  // Remember the strip's terminal order, so the next reload restores it.
  const terminalTabOrder = useMemo(
    () => stripTabs(state).flatMap((tab) => (tab.type === 'terminal' ? [tab.termId] : [])),
    [state],
  )
  useEffect(() => {
    useTerminalStore.getState().noteTerminalOrder(workspace, terminalTabOrder)
  }, [workspace, terminalTabOrder, terminalMetas])

  const visibleTabs = useMemo(() => stripTabs(state).filter((tab) => !hidden(tab)), [state, hidden])
  const activeTab = useMemo<DockTab | undefined>(() => {
    const id = state.active
    const found = visibleTabs.find((item) => item.id === id)
    if (found) return found
    const termId = terminalIdFromTabId(id)
    const meta = termId ? terminalMetas.find((m) => m.id === termId) : undefined
    if (meta) return { id, type: 'terminal', title: meta.title, termId: meta.id }
    return visibleTabs[0]
  }, [state.active, visibleTabs, terminalMetas])
  const activeTabId = activeTab?.id ?? ''

  // ── Opening ───────────────────────────────────────────────────────────────
  type OpenOptions = { preview?: boolean }
  const openTab = useCallback((tab: DockTab, options?: OpenTabOptions) => {
    setState((current) => openStripTab(current, tab, options))
  }, [])

  const openFileTab = useCallback((file: WorkspaceFileInfo, options?: OpenOptions) => {
    // A page keeps its tab: replacing it would lose its state and comments.
    openTab({ id: fileTabId(file.path), type: 'file', title: file.name || basename(file.path), file }, isHtmlFile(file) ? undefined : options)
    onFileSelect?.(file)
  }, [openTab, onFileSelect])

  const openDiffTab = useCallback((file: ChangedFileInfo, options?: OpenOptions) => {
    openTab({ id: diffTabId(file.path), type: 'diff', title: basename(file.path), path: file.path, status: file.status }, options)
  }, [openTab])

  const openCommitTab = useCallback((commit: GitCommit, options?: OpenOptions) => {
    openTab({ id: commitTabId(commit.sha), type: 'commit', title: commit.short_sha, commit }, options)
  }, [openTab])

  /** Show a local site in the one Preview tab (opened if need be), in place of the page it showed; a workspace page in its file tab. */
  const openPreviewTab = useCallback((target: PreviewTarget, options?: { focusOnly?: boolean }) => {
    if (target.kind === 'file') {
      onPageOpened?.(target.path)
      openFileTab(pageFile(target.path))
      return
    }
    const id = BROWSER_TAB_ID
    setState((current) => {
      const existing = current.tabs.find((item) => item.id === id)
      if (existing && options?.focusOnly) return activateTab(current, id)
      const shown = existing?.type === 'preview' ? existing : null
      const navKey = shown ? shown.navKey + 1 : 0
      // The same page asked for again keeps the title it reported.
      const same = shown?.fromPage && previewTargetKey(shown.target) === previewTargetKey(target)
      return openStripTab(current, same ? { ...shown, target, navKey } : { id, type: 'preview', title: previewTabTitle(target), target, navKey })
    })
  }, [openFileTab, onPageOpened])

  /** The page in the Preview tab named itself (its ``<title>``). Without one the tab says its address. */
  const retitlePreviewTab = useCallback((tabId: string, pageTitle: string) => {
    setState((current) => {
      const title = pageTitle.trim()
      const tabs = current.tabs.map((tab) => {
        if (tab.id !== tabId || tab.type !== 'preview') return tab
        const next = title ? { ...tab, title, fromPage: true } : { ...tab, title: previewTabTitle(tab.target), fromPage: false }
        return next.title === tab.title && next.fromPage === Boolean(tab.fromPage) ? tab : next
      })
      return tabs.some((tab, i) => tab !== current.tabs[i]) ? { ...current, tabs } : current
    })
  }, [])

  /** Open the Changes tab, or show the open one. Never in a chat workspace. */
  const openGitTab = useCallback(() => {
    if (!noGit) openTab(REVIEW_TAB)
  }, [noGit, openTab])

  /** Open the History tab, or show the open one. Never in a chat workspace. */
  const openHistoryTab = useCallback(() => {
    if (!noGit) openTab(HISTORY_TAB)
  }, [noGit, openTab])

  /** A new shell, in a tab of its own. */
  const openTerminal = useCallback(() => {
    const id = useTerminalStore.getState().open({ workspace }, workspace)
    const meta = useTerminalStore.getState().sessionsForContext(workspace).find((m) => m.id === id)
    const tab: DockTab = { id: terminalTabId(id), type: 'terminal', title: meta?.title ?? `Terminal ${id}`, termId: id }
    openTab(tab)
    return id
  }, [workspace, openTab])

  /**
   * Show the last shell (where it is), or start one. After a reload the shell
   * that was in front comes first, as the restored ``frontBackendId``; a shell
   * asked for by name (a "Command finished" notice's Show) comes before both.
   */
  const showOrOpenTerminal = useCallback((preferRestored: boolean) => {
    const metas = useTerminalStore.getState().sessionsForContext(workspace)
    const requested = takeTerminalShowRequest()
    const front = preferRestored ? useTerminalStore.getState().restoredActiveBackendId(workspace) : undefined
    const target = metas.find((m) => m.id === requested)
      ?? metas.find((m) => front !== undefined && m.backendId === front)
      ?? metas[metas.length - 1]
    if (target) setState((current) => activateTab(syncTerminalTabs(current, metas, target.id), terminalTabId(target.id)))
    else openTerminal()
  }, [workspace, openTerminal])

  /**
   * Open Terminal. Right after a reload the shells are still being listed, so
   * a request that arrives then waits for them (bounded) rather than
   * spawning a shell next to the ones about to come back.
   */
  const focusOrOpenTerminal = useCallback(() => {
    const waiting = useTerminalStore.getState().waitForRestore(workspace)
    if (!waiting) {
      showOrOpenTerminal(false)
      return
    }
    void waiting.then(() => {
      if (mountedWorkspaceRef.current === workspace) showOrOpenTerminal(true)
    })
  }, [workspace, showOrOpenTerminal])

  /**
   * Run in terminal: the last shell sitting at its prompt comes to the front
   * and takes the command; with none (no terminal, or each one busy with a
   * dev server or a build) a new shell does. Never a busy one: the command
   * would be typed into the program running there.
   */
  const runInTerminal = useCallback((command: string) => {
    const run = () => {
      const store = useTerminalStore.getState()
      const metas = store.sessionsForContext(workspace)
      const idle = [...metas].reverse().find((meta) => store.isIdleShell(meta.id))
      if (idle) setState((current) => activateTab(syncTerminalTabs(current, metas, idle.id), terminalTabId(idle.id)))
      useTerminalStore.getState().runCommand(idle?.id ?? openTerminal(), command)
    }
    // Right after a reload the shells are still being listed: wait for them.
    const waiting = useTerminalStore.getState().waitForRestore(workspace)
    if (!waiting) {
      run()
      return
    }
    void waiting.then(() => {
      if (mountedWorkspaceRef.current === workspace) run()
    })
  }, [workspace, openTerminal])

  // ── Shell requests ────────────────────────────────────────────────────────
  const handled = (slot: DockRequestSlot) => (key: number) => onRequestHandled?.(slot, key)
  useKeyedRequest({ key: terminalOpenKey }, undefined, focusOrOpenTerminal, handled('terminalOpen'))
  useKeyedRequest(terminalRunRequest, undefined, (request) => runInTerminal(request.command), handled('terminalRun'))
  useKeyedRequest(viewRequest, undefined, (request) => {
    if (noGit && GIT_VIEWS.has(request.view)) return
    openTab(viewTab(request.view))
  }, handled('view'))
  // Files and diffs opened from the transcript or a list are previews.
  useKeyedRequest(diffRequest, undefined, (request) => {
    openDiffTab({ path: request.path, status: request.status ?? 'M', additions: 0, deletions: 0 }, { preview: true })
  }, handled('diff'))
  useKeyedRequest(previewRequest, undefined, (request) => {
    openPreviewTab(request.target, { focusOnly: request.focusOnly })
  }, handled('preview'))
  useKeyedRequest(attachmentRequest, undefined, (request) => {
    openTab(attachmentTab(request.item), { preview: true })
  }, handled('attachment'))
  // A plugin panel asked for from the palette or a plugin command (``usePluginPanelStore``).
  const pluginPanelRequest = usePluginPanelStore((s) => s.request)
  useKeyedRequest(pluginPanelRequest, pluginPanelHandledKey, (request) => {
    openTab(pluginPanelTab(request))
  })
  // A background command's output, asked for from the transcript or the waiting list (``useCommandTabStore``).
  const commandRequest = useCommandTabStore((s) => s.request)
  useKeyedRequest(commandRequest, commandTabHandledKey, (request) => {
    openTab(commandTab(request))
  })

  // ── Active view (for the shell's toggles) ─────────────────────────────────
  const activeView: DockView | null = activeTab && isViewTab(activeTab) ? activeTab.type : null
  const onActiveViewChangeRef = useRef(onActiveViewChange)
  useEffect(() => {
    onActiveViewChangeRef.current = onActiveViewChange
  }, [onActiveViewChange])
  useEffect(() => {
    onActiveViewChangeRef.current?.(activeView)
  }, [activeView])
  useEffect(() => () => onActiveViewChangeRef.current?.(null), [])

  // The active tab went away without a close (its terminal exited, or a
  // chat workspace hides Git): show the first tab, or the launcher. A Plan
  // or Result tab that waits for its plan or goal keeps its place: the submit
  // asks for the tab before the plan arrives, and a shell restored meanwhile
  // must not take the front from it.
  useEffect(() => {
    setState((current) => {
      const strip = stripTabs(current).filter((tab) => !hidden(tab))
      const waiting = current.tabs.some((tab) => tab.id === current.active
        && ((tab.type === 'plan' && !hasPlan) || (tab.type === 'result' && !hasResult)))
      const known = waiting || strip.some((tab) => tab.id === current.active)
      const termId = terminalIdFromTabId(current.active)
      const liveTerminal = termId !== null && terminalMetas.some((m) => m.id === termId) && current.tabs.some((tab) => tab.id === current.active)
      const fallback = strip[0]?.id ?? ''
      return !known && !liveTerminal && current.active !== fallback ? { ...current, active: fallback } : current
    })
  }, [visibleTabs, terminalMetas, hidden, hasPlan, hasResult])

  // ── Closing ───────────────────────────────────────────────────────────────
  /**
   * Close several tabs at once (no confirmation; see ``requestCloseTabs``).
   * ``show`` is the tab left on show (the one a tab menu was opened on),
   * instead of the one used before.
   */
  const closeTabs = (ids: readonly string[], show?: string) => {
    const closing = new Set(ids)
    if (closing.size === 0) return
    const targets = state.tabs.filter((item) => closing.has(item.id))
    for (const target of targets) {
      if (target.type === 'terminal') useTerminalStore.getState().close(target.termId)
    }
    const next = closeStripTabs(show && !closing.has(show) ? activateTab(state, show) : state, ids)
    setState(next)
    for (const target of targets) onTabClosed?.(target)
    // The last tab takes the canvas with it. A phone's empty canvas is a page that lists what it opens.
    if (!phone && visibleTabs.every((tab) => closing.has(tab.id))) onCloseDock?.()
    if (closing.has(activeTabId)) {
      const shown = next.tabs.find((tab) => tab.id === next.active)
      onFileSelect?.(shown?.type === 'file' ? shown.file : null)
    }
  }
  const closeTab = (id: string) => closeTabs([id])

  // ⌘W on a terminal whose shell is still running asks first: the key is
  // easy to hit while typing in it, and closing stops the shell. The tab's ×
  // button is a deliberate click and closes right away, unless a command is
  // running in that terminal: closing would kill it.
  const [confirmCloseIds, setConfirmCloseIds] = useState<string[] | null>(null)
  const confirmShowRef = useRef<string | undefined>(undefined)
  const findTab = (id: string) => visibleTabs.find((tab) => tab.id === id)
  /** Close tabs, asking first when that would stop a running shell. */
  const requestCloseTabs = (ids: readonly string[], show?: string) => {
    confirmShowRef.current = show
    if (ids.some((id) => isRunningTerminal(findTab(id)))) setConfirmCloseIds([...ids])
    else closeTabs(ids, show)
  }
  /** The tab's × and middle-click: asks only while a command is running. */
  const requestCloseTab = (id: string) => {
    confirmShowRef.current = undefined
    if (isBusyTerminal(findTab(id))) setConfirmCloseIds([id])
    else closeTab(id)
  }
  /** Tab menu: every other tab. The kept tab becomes active. */
  const closeOtherTabs = (id: string) => {
    setState((current) => activateTab(current, id))
    requestCloseTabs(visibleTabs.filter((tab) => tab.id !== id).map((tab) => tab.id), id)
  }
  /** Tab menu: the tabs after this one; it shows if the open one goes. */
  const closeTabsToRight = (id: string) => {
    const index = visibleTabs.findIndex((tab) => tab.id === id)
    if (index < 0) return
    const beside = visibleTabs.slice(index + 1)
    if (beside.length === 0) return
    const takesActive = beside.some((tab) => tab.id === state.active)
    if (takesActive) setState((current) => activateTab(current, id))
    requestCloseTabs(beside.map((tab) => tab.id), takesActive ? id : undefined)
  }
  /** Tab menu: every tab. */
  const closeAllTabs = () => requestCloseTabs(visibleTabs.map((tab) => tab.id))
  // On an empty launcher the key closes the dock; with the dock closed it is
  // left alone, so the desktop's native Close Window still works. Behind a
  // dialog the dispatcher swallows it.
  useAppShortcut('closeTab', () => {
    if (!activeTab) {
      onCloseDock?.()
      return
    }
    if (isRunningTerminal(activeTab)) {
      confirmShowRef.current = undefined
      setConfirmCloseIds([activeTab.id])
      return
    }
    closeTab(activeTab.id)
  }, {
    enabled: open && (activeTab !== undefined || onCloseDock !== undefined),
  })
  const confirmCloseTab = () => {
    if (confirmCloseIds) closeTabs(confirmCloseIds, confirmShowRef.current)
    setConfirmCloseIds(null)
  }
  const cancelCloseTab = () => setConfirmCloseIds(null)
  // ⌘⇧T: the latest close comes back (``reopenClosedTab``), like a browser's.
  useAppShortcut('reopenTab', () => {
    const next = reopenClosedTab(state)
    if (next === state) return
    setState(next)
    const shown = next.tabs.find((tab) => tab.id === next.active)
    if (shown?.type === 'file') onFileSelect?.(shown.file)
  }, { enabled: open && (state.closed?.length ?? 0) > 0 })
  // What the confirmation names: the running terminals among the batch.
  const confirmCloseTitles = (confirmCloseIds ?? [])
    .map((id) => findTab(id))
    .filter((tab) => isRunningTerminal(tab))
    .map((tab) => tab!.title)

  // ── Activating, moving ────────────────────────────────────────────────────
  const activate = useCallback((id: string) => {
    setState((current) => activateTab(current, id))
    const tab = visibleTabs.find((item) => item.id === id)
    if (tab?.type === 'file') onFileSelect?.(tab.file)
  }, [onFileSelect, visibleTabs])
  const keep = useCallback((id: string) => setState((current) => keepTab(current, id)), [])
  const moveWithin = useCallback((id: string, toIndex: number) => setState((current) => moveWithinStrip(current, id, toIndex)), [])

  // The palette's Switch tab… (⌘T) lists these (``dock-tab-list``).
  useEffect(() => {
    useDockTabListStore.setState({ list: { tabs: visibleTabs, activeId: activeTabId, activate } })
  }, [visibleTabs, activeTabId, activate])
  useEffect(() => () => useDockTabListStore.setState({ list: null }), [])

  // ⌘1–⌘8 pick a tab by position, ⌘9 the last one
  // (browsers, editors); ⌃Tab / ⌃⇧Tab step through them, and so does the
  // platform's own pair: ⌘⇧] / ⌘⇧[ on macOS, Ctrl+PageDown / PageUp
  // elsewhere. Only while the dock is open. Focus
  // follows only when it was already in the dock, so
  // switching the file beside the composer does not pull the caret out of it.
  const activateByKey = (id: string | undefined) => {
    if (!id) return
    const follow = focusIsInDock()
    activate(id)
    if (follow) focusTab?.(id)
  }
  const stepTab = (delta: number) => {
    if (visibleTabs.length === 0) return
    const index = Math.max(0, visibleTabs.findIndex((tab) => tab.id === activeTabId))
    activateByKey(visibleTabs[(index + delta + visibleTabs.length) % visibleTabs.length]?.id)
  }
  const stepKeys = dockTabStepKeys(getPlatform().os)
  useShortcuts([
    ...DOCK_TAB_SHORTCUTS.map((name, i) => appShortcut(name, () => {
      activateByKey(i === DOCK_TAB_SHORTCUTS.length - 1 ? visibleTabs.at(-1)?.id : visibleTabs[i]?.id)
    })),
    { chord: NEXT_DOCK_TAB_CHORD, handler: () => stepTab(1), options: { allowInEditable: true } },
    { chord: PREV_DOCK_TAB_CHORD, handler: () => stepTab(-1), options: { allowInEditable: true } },
    { chord: stepKeys.next, handler: () => stepTab(1), options: { allowInEditable: true } },
    { chord: stepKeys.prev, handler: () => stepTab(-1), options: { allowInEditable: true } },
  ], { enabled: open && visibleTabs.length > 0 })

  return {
    state,
    visibleTabs,
    activeTabId,
    activeTab,
    terminalMetas,
    openTab,
    openFileTab,
    openDiffTab,
    openCommitTab,
    openPreviewTab,
    retitlePreviewTab,
    openGitTab,
    openHistoryTab,
    openTerminal,
    activate,
    setActiveTabId: activate,
    keep,
    moveWithin,
    closeTab: requestCloseTab,
    closeOtherTabs,
    closeTabsToRight,
    closeAllTabs,
    confirmCloseOpen: confirmCloseIds !== null,
    confirmCloseTitles,
    confirmCloseTab,
    cancelCloseTab,
  }
}
