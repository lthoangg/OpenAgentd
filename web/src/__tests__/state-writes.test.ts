/**
 * State machines guard (``web/src/AGENTS.md`` → State machines). A
 * lifecycle lives in one state field and changes only through its machine's
 * ``transition`` (``utils/machine.ts``); flags such as "working" or "connected"
 * are derived from it with a selector, never stored beside it.
 *
 * ``MACHINES`` lists every machine: the file that defines it and the store
 * fields that hold its state. A ``defineMachine(`` in a file not listed here
 * fails, so a new machine is registered here first. A write to a listed
 * field that is not ``<machine>.transition(…)`` fails too. The first value
 * is set either by a whole file (``initial``) or, tighter, by naming the
 * constant or constructor the machine module exports (``initialValues``:
 * ``liveAnswer: NO_ANSWER`` passes, ``liveAnswer: null`` does not).
 *
 * ``SINGLE_WRITER`` names data a machine reads that has one writer (an
 * agent's status, set only by ``setAgentStatus``).
 *
 * A machine a component holds with ``useReducer`` names that component in
 * ``heldIn``, with every other ``useState`` there and why it is not part of
 * the machine. A new ``useState`` beside it fails until it is listed, and an
 * in-flight flag (``loading``, ``busy``, ``pending`` …) cannot be listed: it
 * is a phase, so it belongs in a machine.
 */
import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

const FILES = sourceFiles(SRC).map((path) => ({ rel: relative(SRC, path), text: readFileSync(path, 'utf8') }))

interface MachineEntry {
  /** The file whose ``defineMachine`` call makes it. */
  file: string
  /** Store fields (or a hook's ref, ``name.current``) that hold its state. */
  fields: string[]
  /** Files that may write a field's first value (defaults, a reset). */
  initial: string[]
  /**
   * Constants or constructors, exported by the machine module, that a write
   * may assign as the first value (``liveAnswer: NO_ANSWER``). Narrower than
   * ``initial``: only that expression is allowed, in any file.
   */
  initialValues?: string[]
  /** The component that holds it with ``useReducer`` (``heldIn`` above). */
  heldIn?: ReducerHost
}

interface ReducerHost {
  /** The file of the component or hook that calls ``useReducer``. */
  file: string
  /** Every other ``useState`` in that component, by name, with why it is not part of the machine. */
  siblings: Record<string, string>
}

// ambient: the desktop pet holds several machines; every other useState in ``Pet``.
const PET_SIBLINGS: Record<string, string> = {
  view: "the shell's settings, status and frame: data from the shell",
  reaction: 'a short reaction (hop, droop) over the pose: one value its timer clears',
  lastActivity: 'when something last happened, for falling asleep: a clock value',
  now: 'the clock, ticked for falling asleep',
  windowSize: "the page's size, the world before the shell places the window: a measure",
  x: 'where it stands across: a position',
  y: 'the height it stands at: a position',
  facingLeft: 'which way it faces: drawing data',
  menuOpen: 'its native right-click menu is up: a hold beside any motion (a jump or a fall goes on under it)',
  motion: 'the mirror of petMotion.current for drawing, set only by move',
  zoom: 'the mirror of petZoom.current for drawing, set only by moveZoom',
  windows: "other apps' windows it can climb: data from the shell",
  dust: "where a landing's puff of dust is: a timed drawing",
  say: 'its reply to a poke: one value its timer clears',
}

export const MACHINES: Record<string, MachineEntry> = {
  'session run': {
    file: 'stores/useAgentStore/run-state.ts',
    fields: ['sessionRun'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'question card': {
    file: 'stores/useAgentStore/question-state.ts',
    fields: ['questionCard'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'session link': {
    file: 'stores/useAgentStore/link-state.ts',
    fields: ['streamLink'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'transcript follow': {
    file: 'hooks/follow-state.ts',
    fields: ['followMode.current'],
    initial: [],
    heldIn: {
      file: 'hooks/useAutoFollowScroll.ts',
      siblings: { showScrollBtn: 'whether the jump-to-latest button shows, drawn from the scroll position' },
    },
  },
  'stop key': {
    file: 'components/InputComposer/stop-key-state.ts',
    // Held by ``useReducer(stopKeyStep)``, so it has no write to look for.
    fields: ['stopKey'],
    initial: [],
    heldIn: { file: 'components/InputComposer/useStopKey.ts', siblings: {} },
  },
  'cloud pairing ui': {
    file: 'components/settings/pages/pairing-ui-state.ts',
    // Held by ``useReducer(pairingStep)``, so it has no write to look for.
    fields: ['pairingUi'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.remote.tsx',
      siblings: {
        seenStatus: 'the last cloud status handed to the machine, kept to notice the next one during render',
        roles: 'the roles picked before signing in: form input, not a phase',
      },
    },
  },
  'server form': {
    file: 'components/servers/server-form-state.ts',
    // Held by ``useReducer(serverFormStep)``.
    fields: ['formState'],
    initial: [],
    heldIn: {
      file: 'components/AppBackendPanel.tsx',
      siblings: {
        panelView: 'the mirror of serverPanel.current for drawing, written only by sendPanel',
        confirm: 'which confirmation dialog is open (stop, remove): a toggle',
        rowSheet: "the open row's action sheet on touch: a toggle",
        details: 'which computer Details is on: a target',
        detailsOpen: 'whether Details is open: a toggle',
        serverHealth: 'the last ping of each listed address: status data',
        listError: 'the last failed list action, shown under the list: data',
        watchStates: "the desktop's background connection state of each server: status data",
      },
    },
  },
  'terminal shell': {
    file: 'stores/terminal-state.ts',
    fields: ['shellState'],
    // The store sets a new tab's first value; the tab bar draws a
    // placeholder for a tab whose session is not in the store yet.
    initial: ['stores/useTerminalStore.ts', 'components/WorkspacePanel/DockTabBar.tsx'],
  },
  'draft handoff': {
    file: 'components/AgentChatView/handoff-state.ts',
    // Held by ``useReducer(handoffStep)``.
    fields: ['handoffState'],
    initial: [],
    heldIn: { file: 'components/AgentChatView/useDraftHandoff.ts', siblings: {} },
  },
  'btw answer': {
    file: 'stores/btw-state.ts',
    fields: ['liveAnswer'],
    initial: [],
    // A session starts with no answer; every other write is a transition.
    initialValues: ['NO_ANSWER'],
  },
  'outgoing message': {
    file: 'stores/useAgentStore/outgoing-state.ts',
    // A local of ``sendMessage``, not a store field; it starts from ``beginSend``.
    fields: ['outbound'],
    initial: [],
    initialValues: ['beginSend'],
  },
  'server update': {
    file: 'stores/server-update-state.ts',
    fields: ['updatePhase'],
    initial: ['stores/useServerUpdateStore.ts'],
  },
  'lsp install prompt': {
    file: 'stores/lsp-prompt-state.ts',
    fields: ['lspPrompt'],
    initial: ['stores/useLspInstallStore.ts'],
  },
  'join approval': {
    file: 'hooks/approval-tap-state.ts',
    // Held by ``useReducer(approvalTapStep)``.
    fields: ['approvalTap'],
    initial: [],
    heldIn: { file: 'hooks/use-phone-cloud-sync.tsx', siblings: {} },
  },
  'terminal touch': {
    file: 'components/Terminal/terminal-touch-state.ts',
    fields: ['touchGesture.current'],
    initial: [],
    heldIn: { file: 'components/Terminal/use-terminal-touch.ts', siblings: {} },
  },
  'mode switch': {
    file: 'stores/useAgentStore/mode-switch-state.ts',
    fields: ['modeSwitch'],
    initial: ['stores/useAgentStore/session-slice.ts'],
  },
  revert: {
    file: 'stores/useAgentStore/revert-state.ts',
    fields: ['revertState'],
    initial: ['stores/useAgentStore/session-slice.ts'],
  },
  'queued message': {
    file: 'stores/useAgentStore/queued-message-state.ts',
    // One machine per message id, in a map: a write to the field is the whole map.
    fields: ['queuedCancels'],
    initial: [],
    initialValues: ['NO_QUEUED_CHANGES'],
  },
  failure: {
    file: 'stores/useAgentStore/failure-state.ts',
    // One machine per source, in a record: a write to the field is the whole record.
    fields: ['failureSlots'],
    initial: [],
    initialValues: ['NO_FAILURES'],
  },
  'run settings': {
    file: 'stores/useAgentStore/run-settings-state.ts',
    fields: ['runSettingsState'],
    initial: ['stores/useAgentStore/session-slice.ts'],
  },
  'stream resync': {
    file: 'stores/useAgentStore/resync-state.ts',
    fields: ['streamResync'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'stream replay': {
    file: 'stores/useAgentStore/replay-state.ts',
    fields: ['streamReplay'],
    initial: ['stores/useAgentStore/stream-slice.ts'],
  },
  'approval sheet': {
    file: 'components/account/approval-sheet-state.ts',
    // A ref beside a state that mirrors it for drawing (``ApprovalSheet``).
    fields: ['sheet.current'],
    initial: [],
    heldIn: {
      file: 'components/account/ApprovalSheet.tsx',
      siblings: {
        state: 'the mirror of sheet.current for drawing, set only by move',
        roles: "the person's choice of roles: form input",
        approver: 'whether the new device may approve others: form input',
      },
    },
  },
  'approval watch': {
    file: 'components/account/approval-watch-state.ts',
    fields: ['watch.current'],
    initial: [],
    heldIn: {
      file: 'components/account/DesktopApprovalWatcher.tsx',
      siblings: { state: 'the mirror of watch.current for drawing, set only by move' },
    },
  },
  'question submission': {
    file: 'components/AskUser/question-submission-state.ts',
    fields: ['submission.current'],
    initial: [],
    heldIn: {
      file: 'components/AskUser/useQuestionResolver.ts',
      siblings: { state: 'the mirror of submission.current for drawing, set only by move' },
    },
  },
  'question surface': {
    file: 'stores/question-surface-state.ts',
    fields: ['questionSurface'],
    initial: ['stores/useQuestionSurfaceStore.ts'],
  },
  'desktop update': {
    file: 'components/desktop-update-state.ts',
    fields: ['desktopUpdate.current'],
    initial: [],
    heldIn: {
      file: 'components/UpdateCard.tsx',
      siblings: {
        update: 'the mirror of desktopUpdate.current for drawing, set only by move',
        tauriReady: "whether the shell's updater is listening; the card and the timer need it",
        nextAutomaticCheckAt: 'when the next automatic check is due: a timer deadline',
      },
    },
  },
  startup: {
    file: 'startup-state.ts',
    // Held by ``useReducer(startupStep)`` in ``App``.
    fields: ['startup'],
    initial: [],
    heldIn: {
      file: 'App.tsx',
      siblings: { backendDialogOpen: 'whether the server picker dialog is open: a toggle' },
    },
  },
  'worktree removal': {
    file: 'components/Sidebar/worktree-removal-state.ts',
    // The sidebar's map of removals by directory, held by ``useReducer(removalsStep)``.
    fields: ['worktreeRemovals'],
    initial: [],
    heldIn: { file: 'components/Sidebar/useWorktreeActions.ts', siblings: {} },
  },
  'plan editor': {
    file: 'components/WorkspacePanel/plan-editor-state.ts',
    // Held by ``useReducer(planEditorStep)`` in ``PlanTabView``.
    fields: ['planEditor'],
    initial: [],
    heldIn: {
      file: 'components/WorkspacePanel/PlanTabView.tsx',
      siblings: {
        anchored: "where the comment's passage ends on screen: a layout measure",
        heldSelection: 'the last selection, held briefly on touch so the Comment action survives the tap',
        showComments: 'whether saved comments are unfolded on a phone: a toggle',
        turnsFocused: 'focus in the turns field, which keeps its row mounted',
        compactSeen: 'whether the phone footer was compact at the last render, to fold it when the keyboard goes down',
        confirmClear: 'whether the clear confirmation is open: a toggle',
        appendixFor: 'the session whose Appendix fold was read, to reread it on a switch',
        appendixOpen: 'whether the Appendix is unfolded: a toggle',
        pendingQuote: 'an Appendix passage to scroll to once the Appendix shows: a target, not a request',
      },
    },
  },
  'dock request': {
    file: 'components/WorkspacePanel/dock-requests-state.ts',
    // The overlay state's map of requests by slot, held by ``useReducer(dockRequestsStep)``.
    fields: ['dockRequests'],
    initial: [],
    heldIn: {
      file: 'components/AgentChatView/useOverlayState.ts',
      siblings: {
        mobileSidebarOpen: 'whether the phone sidebar is open: a toggle',
        workspacePanel: 'which Review panel view shows, if any',
        fileViewer: 'the file open in the viewer',
        fileOpenKey: 'a counter that reopens the viewer on the same file',
        dockActiveView: 'the dock view in front',
        sidebarDrawerOpen: 'whether the sidebar drawer is open: a toggle',
        openWorkspaceDialogKey: 'a counter bumped by the open-workspace shortcut',
        searchSessionsKey: 'a counter bumped by the session-search shortcut',
        dockRestored: 'the Review panel was restored once on this window; set once, never cleared',
      },
    },
  },
  'server panel': {
    file: 'components/servers/server-panel-state.ts',
    // A ref in ``AppBackendPanel``, so an async flow reads the state as it is
    // now; ``panelView`` mirrors it for drawing.
    fields: ['serverPanel.current'],
    initial: [],
    heldIn: {
      file: 'components/AppBackendPanel.tsx',
      siblings: {
        panelView: 'the mirror of serverPanel.current for drawing, written only by sendPanel',
        confirm: 'which confirmation dialog is open (stop, remove): a toggle',
        rowSheet: "the open row's action sheet on touch: a toggle",
        details: 'which computer Details is on: a target',
        detailsOpen: 'whether Details is open: a toggle',
        serverHealth: 'the last ping of each listed address: status data',
        listError: 'the last failed list action, shown under the list: data',
        watchStates: "the desktop's background connection state of each server: status data",
      },
    },
  },
  'worktree dialog': {
    file: 'components/Sidebar/worktree-dialog-state.ts',
    // The Create, Rename and removal-confirmation dialogs as one state, held by
    // ``useReducer(worktreeDialogMachine.transition)`` beside the removals map.
    fields: ['worktreeDialog'],
    initial: [],
    heldIn: { file: 'components/Sidebar/useWorktreeActions.ts', siblings: {} },
  },
  // overlays
  overlay: {
    file: 'stores/overlay-state.ts',
    // The one surface over the app (``useUIStore``); it starts with none open.
    fields: ['uiOverlay'],
    initial: [],
    initialValues: ['NO_OVERLAY'],
  },
  'overlay request': {
    file: 'stores/overlay-request-state.ts',
    // A surface asked for before the chat view can place it (``useUIStore``).
    fields: ['overlayRequest'],
    initial: [],
    initialValues: ['NO_OVERLAY_REQUEST'],
  },
  // ambient
  'island presence': {
    file: 'island/island-state.ts',
    // Held by ``useReducer(islandPresenceStep)`` in ``Island``.
    fields: ['presence'],
    initial: [],
    heldIn: {
      file: 'island/Island.tsx',
      siblings: {
        status: "the shell's last snapshot of the sessions: status data",
        geometry: "the notch's size and place: data from the shell",
        settings: 'the island settings: data from the shell',
        hover: 'which control the pointer is over: a pointer reading',
        menuStatus: 'the snapshot frozen while a native menu is up; null without a menu, so one field',
        listHeight: "the open list's measured height: a layout measure",
        later: 'the rows put off with Later: data the user chose',
      },
    },
  },
  'pet zoom': {
    file: 'pet/pet-zoom-state.ts',
    // A ref in ``Pet``, so its walk loop reads the dashes left between frames; ``zoom`` mirrors it for drawing.
    fields: ['petZoom.current'],
    initial: [],
    heldIn: { file: 'pet/Pet.tsx', siblings: PET_SIBLINGS },
  },
  'pet motion': {
    file: 'pet/pet-motion-state.ts',
    // A ref in ``Pet``, so the moves' timer chains (useMoves) and the pointer
    // read it as it is now; ``motion`` mirrors it for drawing.
    fields: ['petMotion.current'],
    initial: [],
    heldIn: { file: 'pet/Pet.tsx', siblings: PET_SIBLINGS },
  },
  'pet laptop': {
    file: 'pet/pet-laptop-state.ts',
    // Held by ``useReducer(petLaptopStep)`` in ``Pet``.
    fields: ['laptop'],
    initial: [],
    heldIn: { file: 'pet/Pet.tsx', siblings: PET_SIBLINGS },
  },
  'pet frame': {
    file: 'pet/pet-frame-state.ts',
    // A ref in ``useFrameFit``, so the shell's answers and the timers read it as it is now; ``frameShift`` mirrors it.
    fields: ['petFrame.current'],
    initial: [],
    heldIn: {
      file: 'pet/useFrameFit.ts',
      siblings: {
        frameView: "the window's frame and work area, as the shell last told: data from the shell",
        frameShift: 'the mirror of petFrame.current for drawing, set only by move',
      },
    },
  },
  // canvas
  'preview page': {
    file: 'components/Preview/preview-page-state.ts',
    // A ref in ``PreviewTabView``, so a page message or the coming-back check
    // reads the page as it is now; ``pageView`` mirrors it for drawing.
    fields: ['framePage.current'],
    initial: [],
    heldIn: {
      file: 'components/Preview/PreviewTabView.tsx',
      siblings: {
        info: 'the preview listener the tab frames: data from the server',
        error: "the last failure to open the listener, or the relay's reason: a message",
        addressError: 'why what was typed in the address bar cannot be shown: a message',
        src: 'the address the frame loads',
        frameKey: 'a counter that makes a new frame element',
        path: 'the page path the page last reported',
        pageView: 'the mirror of framePage.current for drawing, set only by movePage',
        mode: 'browse or pick elements to comment on: a toggle the page mirrors',
        deviceId: 'the chosen screen size',
        rotated: 'whether the fixed size is on its side: a toggle',
        consoleEntries: "the page's console lines: data",
        consoleOpen: 'whether the console shows: a toggle',
        comments: 'the comments collected on this page: data',
        draft: 'the element a comment is being written for: a target',
        agentAction: "the agent's latest command here, shown until a timer clears it: data with an expiry",
        resized: "whether the Responsive page's size caption shows after a resize: a toggle a timer turns off",
      },
    },
  },
  'terminal menu': {
    file: 'components/Terminal/terminal-menu-state.ts',
    // Held by ``useReducer(terminalMenuStep)`` in ``TerminalView``.
    fields: ['terminalMenu'],
    initial: [],
    heldIn: {
      file: 'components/Terminal/TerminalView.tsx',
      siblings: {
        modifiers: 'the armed Ctrl and Alt keys, mirrored from modifiersRef for drawing',
        focusWithin: 'whether focus is inside the terminal: a fact of the page',
        commandFieldOn: 'whether the command field shows under the key bar: a saved toggle',
        textSnapshot: "the text Select text shows over the terminal: a target, opened from the menu after it closed",
        find: 'the find bar while it shows, with its first query: an inline bar beside any menu',
        hasSelection: "whether the terminal has a selection: xterm's state, mirrored",
      },
    },
  },
  'dock strip menu': {
    file: 'components/WorkspacePanel/dock-strip-menu-state.ts',
    // Held by ``useReducer(dockStripMenuStep)`` in ``DockTabBar``.
    fields: ['stripMenu'],
    initial: [],
    heldIn: {
      file: 'components/WorkspacePanel/DockTabBar.tsx',
      siblings: { view: 'which ends of the strip are clipped and how many tabs are out of sight: a layout measure' },
    },
  },
  'git actions': {
    file: 'components/WorkspacePanel/git-actions-state.ts',
    // Held by ``useReducer(gitActionsStep)`` in ``useGitActions``; a commit
    // action in flight is its mutation's.
    fields: ['gitActions'],
    initial: [],
    heldIn: { file: 'components/WorkspacePanel/useGitActions.ts', siblings: {} },
  },
  'terminal tab': {
    file: 'components/Terminal/terminal-tab-state.ts',
    // Held by ``useReducer(terminalTabStep)`` in ``TerminalTabButton``.
    fields: ['terminalTab'],
    initial: [],
    heldIn: { file: 'components/Terminal/TerminalTabButton.tsx', siblings: {} },
  },
  'scheduler view': {
    file: 'components/SchedulerPanel/scheduler-view-state.ts',
    // Held by ``useReducer(schedulerViewStep)`` in ``useSchedulerView``, for
    // the Automations overlay and its canvas tab.
    fields: ['schedulerView'],
    initial: [],
    heldIn: { file: 'components/SchedulerPanel/useSchedulerView.ts', siblings: {} },
  },
  'task actions': {
    file: 'components/SchedulerPanel/task-actions-state.ts',
    // Held by ``useReducer(taskActionsStep)`` in ``useTaskActions``, for an
    // automation's list row and its detail.
    fields: ['taskActions'],
    initial: [],
    heldIn: { file: 'components/SchedulerPanel/useTaskActions.ts', siblings: {} },
  },
  'command output': {
    file: 'components/WorkspacePanel/command-output-state.ts',
    // A ref in ``useCommandOutput``, so the read loop folds each answer into
    // the state as it is now; ``shown`` mirrors it for drawing.
    fields: ['commandOutput.current'],
    initial: [],
    heldIn: {
      file: 'components/WorkspacePanel/useCommandOutput.ts',
      siblings: {
        shown: 'the mirror of commandOutput.current for drawing, set only by move',
        wake: 'a counter refresh bumps to read again now: a trigger for the read loop',
      },
    },
  },
  'html frame': {
    file: 'components/WorkspacePanel/html-frame-state.ts',
    // Held by ``useReducer(htmlFrameStep)`` in ``HtmlFileFrame``.
    fields: ['htmlFrame'],
    initial: [],
    heldIn: {
      file: 'components/WorkspacePanel/HtmlFileFrame.tsx',
      siblings: { attempt: 'a counter Retry bumps to open again: a trigger for the open effect' },
    },
  },
  'file text': {
    file: 'components/viewers/file-text-state.ts',
    // Held by ``useReducer(fileTextStep)`` in ``useFileText``, which the file
    // tab's text and the attachment tab's text both read through.
    fields: ['fileContents'],
    initial: [],
    heldIn: {
      file: 'components/viewers/useFileText.ts',
      siblings: { attempt: 'a counter Retry bumps to read the file again: a trigger for the read effect' },
    },
  },
  'dock frame': {
    file: 'components/WorkspacePanel/dock-frame-state.ts',
    // Held by ``useReducer(dockFrameStep)``, moved in render to follow ``open``.
    fields: ['dockFrame'],
    initial: [],
    heldIn: {
      file: 'components/WorkspacePanel/useDockFrame.ts',
      siblings: { openMode: 'the layout mode it opened in, kept while it closes: data from the layout' },
    },
  },
  // screens
  'memory dialog': {
    file: 'components/settings/pages/memory-dialog-state.ts',
    // A ref, so a second press in one frame finds the request running; ``dialog`` mirrors it.
    fields: ['memoryDialog.current'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.memory.tsx',
      siblings: {
        selectedPath: 'the page open in the editor: a target',
        draftContent: "the editor's text: form input",
        newFileName: "the New page dialog's path: form input, kept after a Cancel",
        dialog: 'the mirror of memoryDialog.current for drawing, set only by move',
        phoneEditing: "whether a phone's full-screen editor is up: a toggle",
      },
    },
  },
  'memory lint': {
    file: 'components/settings/pages/memory-lint-state.ts',
    // Held by ``useReducer(memoryLintStep)``.
    fields: ['memoryLint'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.memory.tsx',
      siblings: {
        selectedPath: 'the page open in the editor: a target',
        draftContent: "the editor's text: form input",
        newFileName: "the New page dialog's path: form input, kept after a Cancel",
        dialog: 'the mirror of memoryDialog.current for drawing, set only by move',
        phoneEditing: "whether a phone's full-screen editor is up: a toggle",
      },
    },
  },
  'release notes': {
    file: 'components/release-notes-state.ts',
    // Held by ``useReducer(releaseNotesStep)``.
    fields: ['releaseNotes'],
    initial: [],
    heldIn: { file: 'components/ReleaseNotesDialog.tsx', siblings: { open: 'whether the dialog is up: a toggle' } },
  },
  'connection switch': {
    file: 'components/connection-switch-state.ts',
    // Held by ``useReducer(connectionSwitchStep)``.
    fields: ['connectionSwitch'],
    initial: [],
    heldIn: { file: 'components/ConnectionBanner.tsx', siblings: {} },
  },
  'account flow': {
    file: 'components/phone/account-flow-state.ts',
    // A ref, so the account's changes are read against the flow as it is now; ``flow`` mirrors it.
    fields: ['accountFlow.current'],
    initial: [],
    heldIn: {
      file: 'components/phone/ServersScreen.tsx',
      siblings: {
        flow: 'the mirror of accountFlow.current for drawing, set only by move',
        addComputer: 'the scanned computer Add this computer is open on: a target',
        addError: 'why a scanned computer was not added: a message',
        prefill: "a connect link's address and key: form input for the add form",
        otherWays: 'whether the first screen was set aside for the other ways: a toggle',
      },
    },
  },
  'first screen': {
    file: 'components/phone/welcome-state.ts',
    // Held by ``useReducer(welcomeStep)``, moved in render to follow the screen.
    fields: ['firstScreen'],
    initial: [],
    heldIn: {
      file: 'components/phone/ServersScreen.tsx',
      siblings: {
        flow: 'the mirror of accountFlow.current for drawing, set only by move',
        addComputer: 'the scanned computer Add this computer is open on: a target',
        addError: 'why a scanned computer was not added: a message',
        prefill: "a connect link's address and key: form input for the add form",
        otherWays: 'whether the first screen was set aside for the other ways: a toggle',
      },
    },
  },
  'computer rows': {
    file: 'components/phone/computer-rows-state.ts',
    // A ref, so a second press in one frame finds the first running; ``rowsView`` mirrors it.
    fields: ['rowsAction.current'],
    initial: [],
    heldIn: {
      file: 'components/phone/AccountComputers.tsx',
      siblings: {
        rowsView: 'the mirror of rowsAction.current for drawing, set only by moveRows',
        detailsId: 'which computer Details is on: a target, kept while it closes',
        detailsOpen: 'whether Details is open: a toggle',
        sheet: "the row whose action sheet is open on touch: a target",
        removing: 'the computer the removal question is about: a target',
        promotionView: 'the mirror of promotion.current for drawing, set only by movePromotion',
      },
    },
  },
  'approver promotion': {
    file: 'components/phone/approver-promotion-state.ts',
    fields: ['promotion.current'],
    initial: [],
    heldIn: {
      file: 'components/phone/AccountComputers.tsx',
      siblings: {
        rowsView: 'the mirror of rowsAction.current for drawing, set only by moveRows',
        detailsId: 'which computer Details is on: a target, kept while it closes',
        detailsOpen: 'whether Details is open: a toggle',
        sheet: "the row whose action sheet is open on touch: a target",
        removing: 'the computer the removal question is about: a target',
        promotionView: 'the mirror of promotion.current for drawing, set only by movePromotion',
      },
    },
  },
  'provider check': {
    file: 'components/settings/pages/settings.models/provider-check-state.ts',
    // Held by ``useReducer(providerCheckStep)``.
    fields: ['providerCheck'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.models/ProviderCard.tsx',
      siblings: {
        expanded: 'whether the row is open: a toggle',
        apiKey: 'the key typed: form input',
        keyLabel: "the new key's name: form input",
        baseUrl: "the server's address: form input",
        cloudValues: 'the cloud credential fields typed: form input',
        saveView: 'the mirror of providerSave.current for drawing, set only by moveSave',
        oauthTarget: 'the account the sign-in dialog is for, or none: a target',
        modelsExpanded: 'whether the models list is open: a toggle',
        modelSearch: 'the models filter: form input',
        confirmSignOut: 'whether the sign-out question is open: a toggle',
      },
    },
  },
  'provider save': {
    file: 'components/settings/pages/settings.models/provider-save-state.ts',
    // A ref, so a second Save in one frame finds the first running; ``saveView`` mirrors it.
    fields: ['providerSave.current'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.models/ProviderCard.tsx',
      siblings: {
        expanded: 'whether the row is open: a toggle',
        apiKey: 'the key typed: form input',
        keyLabel: "the new key's name: form input",
        baseUrl: "the server's address: form input",
        cloudValues: 'the cloud credential fields typed: form input',
        saveView: 'the mirror of providerSave.current for drawing, set only by moveSave',
        oauthTarget: 'the account the sign-in dialog is for, or none: a target',
        modelsExpanded: 'whether the models list is open: a toggle',
        modelSearch: 'the models filter: form input',
        confirmSignOut: 'whether the sign-out question is open: a toggle',
      },
    },
  },
  'tray reading': {
    file: 'tray/tray-reading-state.ts',
    // A ref, so ``load`` reads it as it is now without changing; ``reading`` mirrors it.
    fields: ['trayReading.current'],
    initial: [],
    heldIn: {
      file: 'tray/TrayPopup.tsx',
      siblings: {
        selectedServer: 'the server picked: a choice, which the shell may replace with Auto',
        menuOpen: 'whether the server menu is open: a toggle',
        activeOption: "the server menu's highlighted row: a cursor",
        reading: 'the mirror of trayReading.current for drawing, set only by move',
      },
    },
  },
  'about update': {
    file: 'components/settings/pages/about-update-state.ts',
    // A ref, so a second press in one frame finds the first action running; ``update`` mirrors it.
    fields: ['aboutUpdate.current'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.about.tsx',
      siblings: {
        update: 'the mirror of aboutUpdate.current for drawing, set only by move',
        confirmRestart: 'whether the restart question is open: a toggle',
      },
    },
  },
  'model setup': {
    file: 'components/NewSession/model-setup-state.ts',
    // A ref, so a second press in one frame finds the first request running; ``setup`` mirrors it.
    fields: ['modelSetup.current'],
    initial: [],
    heldIn: {
      file: 'components/NewSession/ModelSetupCard.tsx',
      siblings: {
        selectedId: 'the provider whose key form is open: a choice',
        apiKey: 'the key typed: form input',
        oauthProvider: 'the provider the sign-in dialog is for: a target',
        setup: 'the mirror of modelSetup.current for drawing, set only by move',
      },
    },
  },
  'qr scan': {
    file: 'components/phone/qr-scan-state.ts',
    // A ref, so a second tap in one frame finds the camera up; ``view`` mirrors it.
    fields: ['qrScan.current'],
    initial: [],
    heldIn: { file: 'components/phone/useScanAnyCode.ts', siblings: { view: 'the mirror of qrScan.current for drawing, set only by move' } },
  },
  'computer rename': {
    file: 'components/computers/rename-state.ts',
    fields: ['renameEdit.current'],
    initial: [],
    heldIn: { file: 'components/computers/ComputerDetails.tsx', siblings: { view: 'the mirror of renameEdit.current for drawing, set only by move' } },
  },
  'paste address': {
    file: 'components/settings/paste-address-state.ts',
    fields: ['pasteAddress.current'],
    initial: [],
    heldIn: {
      file: 'components/settings/McpSignInWaiting.tsx',
      siblings: {
        value: 'the address pasted: form input',
        view: 'the mirror of pasteAddress.current for drawing, set only by move',
      },
    },
  },
  autostart: {
    file: 'components/settings/autostart-state.ts',
    fields: ['autostart.current'],
    initial: [],
    heldIn: { file: 'components/settings/StartupSection.tsx', siblings: { view: 'the mirror of autostart.current for drawing, set only by move' } },
  },
  'folder browser': {
    file: 'components/settings/pages/folder-browser-state.ts',
    // A ref, so each read takes the number its answer carries; ``view`` mirrors it.
    fields: ['folders.current'],
    initial: [],
    heldIn: { file: 'components/settings/pages/settings.blocked_files.tsx', siblings: { view: 'the mirror of folders.current for drawing, set only by move' } },
  },
  'search test': {
    file: 'components/settings/pages/web-search/search-test-state.ts',
    fields: ['searchTest.current'],
    initial: [],
    heldIn: { file: 'components/settings/pages/web-search/SourceList.tsx', siblings: { view: 'the mirror of searchTest.current for drawing, set only by move' } },
  },
  'open workspace': {
    file: 'components/Sidebar/open-workspace-state.ts',
    // A ref, so a read takes the number its answer carries; ``view`` mirrors it.
    fields: ['openWorkspace.current'],
    initial: [],
    heldIn: { file: 'components/Sidebar/OpenWorkspaceDialog.tsx', siblings: { view: 'the mirror of openWorkspace.current for drawing, set only by move' } },
  },
  'settings draft save': {
    file: 'components/settings/draft-save-state.ts',
    // A ref, so ⌘S twice in one frame saves once; ``saveView`` mirrors it.
    fields: ['draftSave.current'],
    initial: [],
    heldIn: {
      file: 'components/settings/useSettingsDraft.ts',
      siblings: {
        saveView: 'the mirror of draftSave.current for drawing, set only by moveSave',
        state: 'the server snapshot the draft is based on and the draft itself: data',
      },
    },
  },
  'group form': {
    file: 'components/settings/group-form-state.ts',
    // Held by ``useReducer(groupFormStep)``.
    fields: ['groupForm'],
    initial: [],
    heldIn: {
      file: 'components/settings/WorkspaceGroupsSettings.tsx',
      siblings: {
        confirmDelete: 'the group the delete question is about: a target',
        error: "the last failed request's words: a message",
      },
    },
  },
  'approver handover': {
    file: 'components/account/handover-state.ts',
    fields: ['handover.current'],
    initial: [],
    heldIn: {
      file: 'components/account/SignOutDialog.tsx',
      siblings: {
        kept: 'the box that says the recovery code is kept: form input',
        view: 'the mirror of handover.current for drawing, set only by move',
      },
    },
  },
  'invite sheet': {
    file: 'components/account/invite-sheet-state.ts',
    // A ref, so an answer after the sheet went away, or a second tap in one frame, finds it; ``sheet`` mirrors it.
    fields: ['inviteSheet.current'],
    initial: [],
    heldIn: { file: 'components/account/InviteSheet.tsx', siblings: { sheet: 'the mirror of inviteSheet.current for drawing, set only by move' } },
  },
  'oauth login': {
    file: 'components/settings/pages/settings.models/oauth-login-state.ts',
    // A ref, so the stream's callbacks read where the login is now; ``login`` mirrors it.
    fields: ['oauthLogin.current'],
    initial: [],
    heldIn: {
      file: 'components/settings/pages/settings.models/OAuthLoginDialog.tsx',
      siblings: {
        code: 'the address or code pasted: form input',
        login: 'the mirror of oauthLogin.current for drawing, set only by move',
      },
    },
  },
}

/**
 * Fields with one writer: data a machine reads, set only through the named
 * function in the named file: any ``x.<field> = …`` elsewhere under
 * ``under`` fails. An agent's status mirrors the backend's member state, so
 * any status may follow any other, but it is still written in one place,
 * beside the session run it feeds.
 */
const SINGLE_WRITER: Record<string, { field: string; under: string; file: string }> = {
  'agent status (setAgentStatus)': {
    field: 'status',
    under: 'stores/useAgentStore/',
    file: 'stores/useAgentStore/run-state.ts',
  },
}

type SourceFile = { rel: string; text: string }

/** The files under ``under`` that assign ``x.<field> = …`` (not ``==``, not ``=>``). */
function writersOf(field: string, under: string, files: SourceFile[]): string[] {
  const write = new RegExp(`\\.${field}\\s*=(?![=>])`)
  return files.filter(({ rel, text }) => rel.startsWith(under) && write.test(text)).map(({ rel }) => rel)
}

/**
 * The ``useState`` names in the component that holds ``field``, with
 * ``useReducer`` (``const [field, send] = useReducer(``) or in a ref
 * (``name.current``: ``const name = useRef(``): from the top-level
 * ``function`` above that line to the ``}`` that closes it. ``null`` when the
 * file has no such line.
 */
function siblingStates(text: string, field: string): string[] | null {
  const lines = text.split('\n')
  const ref = field.match(/^(\w+)\.current$/)?.[1]
  const held = ref ? new RegExp(`const ${ref}\\s*=\\s*useRef\\b`) : new RegExp(`const \\[${field},\\s*\\w+\\]\\s*=\\s*useReducer\\(`)
  const at = lines.findIndex((line) => held.test(line))
  if (at < 0) return null
  let start = at
  while (start > 0 && !/^(?:export\s+)?(?:default\s+)?function\s/.test(lines[start])) start--
  let end = at
  while (end < lines.length && !lines[end].startsWith('}')) end++
  return lines
    .slice(start, end)
    .map((line) => line.match(/const \[(\w+),\s*\w+\]\s*=\s*useState\b/)?.[1])
    .filter((name): name is string => !!name)
}

/** A ``useState`` name that reads as an in-flight phase, which belongs in a machine. */
const IN_FLIGHT = /(?:loading|busy|pending|saving|scanning|submitting|sending|fetching|inflight)$/i

/** What a reducer host breaks: an unlisted sibling, a listed one that is gone, or an in-flight one. */
function hostProblems(text: string, field: string, siblings: Record<string, string>): string[] {
  const found = siblingStates(text, field)
  if (!found) return [`no \`useReducer\` or \`useRef\` holding \`${field}\``]
  const listed = Object.keys(siblings)
  return [
    ...found.filter((name) => !listed.includes(name)).map((name) => `unlisted useState \`${name}\``),
    ...listed.filter((name) => !found.includes(name)).map((name) => `listed but gone \`${name}\``),
    ...listed.filter((name) => IN_FLIGHT.test(name)).map((name) => `in-flight flag \`${name}\` belongs in the machine`),
  ]
}

describe('state machines', () => {
  it('every defineMachine is registered in MACHINES', () => {
    const defining = FILES.filter(({ rel, text }) => rel !== 'utils/machine.ts' && /\bdefineMachine\s*[<(]/.test(text)).map(({ rel }) => rel)
    expect(defining.sort()).toEqual(Object.values(MACHINES).map((m) => m.file).sort())
  })

  for (const [name, machine] of Object.entries(MACHINES)) {
    it(`${name}: its state changes only through transition`, () => {
      const offenders: string[] = []
      for (const field of machine.fields) {
        const name = field.replace(/\./g, '\\.')
        const first = (machine.initialValues ?? []).map((v) => `${v}\\b`).join('|')
        const firstValue = first ? `(?!\\s*(?:${first}))` : ''
        // ``field = x`` or ``field: x`` (in a set/patch object), unless x is a transition.
        const write = new RegExp(`(?<![\\w.])(?:\\w+\\.)?${name}\\s*(?:=(?![=>])|:(?!:))(?!\\s*[\\w.]*\\.transition\\()${firstValue}`, 'g')
        for (const { rel, text } of FILES) {
          if (machine.initial.includes(rel)) continue
          for (const line of text.split('\n')) {
            const trimmed = line.trim()
            if (/^(?:\*|\/\/|\/\*)/.test(trimmed)) continue
            // A type member (``field: SessionRun``) declares it, not a write.
            if (new RegExp(`^(?:readonly\\s+)?${name}\\??:\\s*[A-Z]`).test(trimmed)) continue
            if (write.test(line)) offenders.push(`${rel}: ${trimmed}`)
            write.lastIndex = 0
          }
        }
      }
      expect(offenders).toEqual([])
    })
  }

  for (const [name, rule] of Object.entries(SINGLE_WRITER)) {
    it(`${name}: written only in ${rule.file}`, () => {
      expect(writersOf(rule.field, rule.under, FILES)).toEqual([rule.file])
    })
  }

  it('a single-writer rule catches a write to its own field, whatever it is called', () => {
    const files = [
      { rel: 'stores/x/owner.ts', text: 'run.phase = next' },
      { rel: 'stores/x/other.ts', text: "stream.phase = 'done'\nstream.status = 'idle'" },
      { rel: 'stores/x/reader.ts', text: "if (run.phase === 'done') stop()\nconst f = (s) => s.phase" },
    ]
    expect(writersOf('phase', 'stores/x/', files)).toEqual(['stores/x/owner.ts', 'stores/x/other.ts'])
    expect(writersOf('status', 'stores/x/', files)).toEqual(['stores/x/other.ts'])
  })

  it('every machine held by useReducer or in a ref names the component that holds it', () => {
    const steps = new Set(
      Object.values(MACHINES).flatMap((m) => {
        const text = FILES.find(({ rel }) => rel === m.file)?.text ?? ''
        return [...text.matchAll(/export\s+(?:const|function)\s+(\w+)/g)].map((match) => match[1])
      }),
    )
    const held: string[] = []
    for (const { rel, text } of FILES) {
      for (const match of text.matchAll(/const \[(\w+),\s*\w+\]\s*=\s*useReducer\((\w+)/g)) {
        if (steps.has(match[2])) held.push(`${rel}: ${match[1]}`)
      }
    }
    // A ref field (``sheet.current``) is held where its ``useRef`` is.
    for (const m of Object.values(MACHINES)) {
      for (const field of m.fields.filter((f) => f.endsWith('.current'))) {
        const ref = new RegExp(`const ${field.slice(0, -'.current'.length)}\\s*=\\s*useRef\\b`)
        for (const { rel, text } of FILES) if (ref.test(text)) held.push(`${rel}: ${field}`)
      }
    }
    const named = Object.values(MACHINES).flatMap((m) => (m.heldIn ? m.fields.map((field) => `${m.heldIn!.file}: ${field}`) : []))
    expect(held.sort()).toEqual(named.sort())
  })

  it('every ref stepped by a transition is a registered field', () => {
    const fields = new Set(Object.values(MACHINES).flatMap((m) => m.fields))
    const stepped = FILES.flatMap(({ rel, text }) =>
      [...text.matchAll(/(?<![\w.])(\w+)\.current\s*=\s*[\w.]*\.transition\(/g)].map((match) => `${rel}: ${match[1]}.current`),
    )
    expect(stepped.filter((entry) => !fields.has(entry.split(': ')[1]))).toEqual([])
  })

  for (const [name, machine] of Object.entries(MACHINES)) {
    if (!machine.heldIn) continue
    const host = machine.heldIn
    it(`${name}: every other useState in ${host.file} is listed, and none is in flight`, () => {
      const text = FILES.find(({ rel }) => rel === host.file)?.text ?? ''
      expect(machine.fields.flatMap((field) => hostProblems(text, field, host.siblings))).toEqual([])
    })
  }

  it('a reducer host fails on a useState beside the machine that is not listed, or is in flight', () => {
    const component = [
      'export function Panel() {',
      '  const [form, send] = useReducer(formStep, CLOSED)',
      '  const [open, setOpen] = useState(false)',
      '  const [busy, setBusy] = useState(false)',
      '  return null',
      '}',
      'function Other() {',
      '  const [unrelated, setUnrelated] = useState(0)',
      '}',
    ].join('\n')
    expect(hostProblems(component, 'form', { open: 'a toggle' })).toEqual(['unlisted useState `busy`'])
    expect(hostProblems(component, 'form', { open: 'a toggle', busy: 'the save runs' })).toEqual([
      'in-flight flag `busy` belongs in the machine',
    ])
    expect(hostProblems(component, 'form', { open: 'a toggle', busy: 'x', gone: 'y' })).toContain('listed but gone `gone`')
  })
})
