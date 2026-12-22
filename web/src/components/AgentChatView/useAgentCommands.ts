/**
 * useAgentCommands — assembles the Command Palette command list for
 * the agent chat view.
 *
 * The palette commands are pure data, but they close over a lot of
 * parent-owned state and callbacks (the various toggle/cycle handlers).
 * Wrapping the assembly in a hook keeps
 * the parent's render body focused on layout while still threading the
 * closures naturally.
 *
 * Group conventions used by ``CommandPalette``:
 *   - ``Session``    — session lifecycle (new chat, …)
 *   - ``View``       — view-mode + panel toggles
 *   - ``Navigation`` — app-level surfaces (Settings, Telemetry)
 */
import { useMemo } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useIsPhone } from '@/hooks/use-is-phone'
import type { Command } from '../CommandPalette'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { openTelemetry } from '@/stores/useTelemetryStore'
import { useUIStore } from '@/stores/useUIStore'
import { useGettingStartedStore } from '@/stores/useGettingStartedStore'
import { usePlatform } from '@/hooks/use-platform'
import { useThemePreference } from '@/hooks/useThemePreference'
import { TEXT_SIZES, useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { openNextNeedsYou } from '@/lib/desktop-commands'
import { THEME_OPTIONS } from '@/components/theme-options'

/** The session's Goal tab as the palette needs it: given whenever it can open. */
export interface UseAgentCommandsGoal {
  /** Opens the dock's Goal tab. */
  onShow: () => void
  /** The chat has a live goal; without one the palette lists no Result. */
  active: boolean
}

interface UseAgentCommandsArgs {
  toggleRunPicker: () => void
  /** Opens scheduled tasks (dock Schedule tab with a workspace, overlay otherwise). */
  toggleScheduler: () => void
  handleWorkspaceFiles: () => void
  /** Project workspaces only: opens or shows the dock's Changes tab. */
  handleOpenGit?: () => void
  /** Project workspaces only: opens or shows the dock's History tab. */
  handleOpenHistory?: () => void
  handleSidebarToggle: () => void

  // Session
  handleNewSession: () => void

  /** Attached workspace only — shows the last terminal tab, or starts a shell. */
  handleOpenTerminal: () => void
  /** Opens the review dock if needed and toggles it over the chat column. */
  handleToggleDockMaximized?: () => void
  /** Desktop with a workspace: split the Review panel's focused pane right (⌘\) or down (⌘⇧\). */
  /** Desktop: find in this session's transcript (⌘F). */
  handleFindInSession?: () => void
  /** Opens the plan (the dock's Plan tab). */
  handleOpenPlan?: () => void
  /** The session has a plan; Open plan is listed only then (or while one waits for review). */
  hasPlan?: boolean
  /** The plan is waiting for the user's review. */
  planAwaitingReview?: boolean
  /** Opens a web preview tab in the review dock (workspace + local backend). */
  handleOpenPreview?: () => void
  /** Once the session exists: reopens its ``/btw`` side questions. */
  handleOpenSideQuestions?: () => void
  /** The session's goal, with a workspace to show its tab in. */
  goal?: UseAgentCommandsGoal
}

/**
 * The palette's one goal entry: it opens the Result tab, where the goal's
 * check, its evidence and what changed are. Only while the chat has a goal:
 * the canvas lists no Result tab before then either.
 */
function goalCommands(goal: UseAgentCommandsArgs['goal']): Command[] {
  if (!goal?.active) return []
  return [{
    id: 'result-open',
    group: 'View',
    label: 'Result',
    description: "The goal's check, its evidence and what changed",
    keywords: 'goal result check evidence objective loop continue autonomous pause resume clear',
    action: goal.onShow,
  }]
}

export function useAgentCommands({
  toggleRunPicker,
  toggleScheduler,
  handleWorkspaceFiles,
  handleOpenGit,
  handleOpenHistory,
  handleSidebarToggle,
  handleNewSession,
  handleOpenTerminal,
  handleToggleDockMaximized,
  handleFindInSession,
  handleOpenPlan,
  hasPlan = false,
  planAwaitingReview = false,
  handleOpenPreview,
  handleOpenSideQuestions,
  goal,
}: UseAgentCommandsArgs): Command[] {
  const openSettings = useSettingsStore((s) => s.openSettings)
  const { preference: theme, setPreference: setTheme } = useThemePreference()
  const readerMode = useDisplayPrefsStore((s) => s.transcriptStyle === 'reader')
  const toggleReaderMode = useDisplayPrefsStore((s) => s.toggleTranscriptStyle)
  const textSize = useDisplayPrefsStore((s) => s.textSize)
  const setTextSize = useDisplayPrefsStore((s) => s.setTextSize)
  const fullWidth = useDisplayPrefsStore((s) => s.chatWidth === 'full')
  const setChatWidth = useDisplayPrefsStore((s) => s.setChatWidth)
  const { isTauri } = usePlatform()
  const shortcut = useShortcutLabel()
  const router = useRouter()
  // A phone has no Dashboard (its Sessions screen lists what runs).
  const isPhone = useIsPhone()
  return useMemo<Command[]>(() => [
    { id: 'new-chat', group: 'Session', label: 'New session', description: 'Start a fresh conversation', shortcut: shortcut('newSession'), action: handleNewSession },
    ...goalCommands(goal),
    { id: 'agent-info',       group: 'Session',    label: 'Model and thinking…', description: 'Model, thinking level and account for the next message', keywords: 'model thinking account key reasoning provider switch', shortcut: shortcut('sessionSettings'), action: toggleRunPicker },
    // Only what applies here (DESIGN.md, "Where you are decides"): no Open
    // plan before there is a plan.
    ...(handleOpenPlan && (hasPlan || planAwaitingReview)
      ? [{
          id: 'open-plan',
          group: 'View' as const,
          label: 'Open plan',
          description: planAwaitingReview
            ? 'Needs you · approve, or reply in chat with changes'
            : "View or edit this session's plan",
          keywords: 'plan review approve request changes reply comment',
          action: handleOpenPlan,
        }]
      : []),
    { id: 'workspace-files',  group: 'View',       label: 'Show or hide the canvas', description: 'The canvas and its open tabs', keywords: 'toggle changed files dock panel review canvas', shortcut: shortcut('workspaceFiles'), action: handleWorkspaceFiles },
    ...(handleOpenSideQuestions
      ? [{
          id: 'side-questions',
          group: 'View' as const,
          label: 'Side questions',
          description: 'Reopen this session\'s /btw questions and answers',
          keywords: 'btw by the way aside side question answer',
          action: handleOpenSideQuestions,
        }]
      : []),
    ...(handleOpenGit
      ? [{ id: 'open-git', group: 'View' as const, label: 'Open Changes', description: 'The changed files and their diffs in the canvas', keywords: 'git changes diff review working tree', shortcut: shortcut('openGit'), action: handleOpenGit }]
      : []),
    ...(handleOpenHistory
      ? [{ id: 'open-history', group: 'View' as const, label: 'Open History', description: 'This branch\'s commits in the canvas', keywords: 'git history commits log branch', action: handleOpenHistory }]
      : []),
    ...(handleToggleDockMaximized
      ? [{ id: 'maximize-dock', group: 'View' as const, label: 'Maximize the canvas', description: 'Give the canvas the full width for diffs, files and terminals', keywords: 'dock', shortcut: shortcut('maximizeDock'), action: handleToggleDockMaximized }]
      : []),
    ...(handleFindInSession
      ? [{ id: 'find-in-session', group: 'Session' as const, label: 'Find in session', description: 'Search this conversation', keywords: 'search text transcript', shortcut: shortcut('findInSession'), action: handleFindInSession }]
      : []),
    { id: 'collapse-sidebar', group: 'View', label: 'Toggle sidebar', description: 'Collapse or expand workspaces and sessions', shortcut: shortcut('sidebar'), action: handleSidebarToggle },
    { id: 'scheduled-tasks',  group: 'View',       label: 'Automations',       description: 'Create, pause and run automations', keywords: 'scheduler schedule cron timed', action: toggleScheduler },
    ...(handleOpenPreview
      ? [{
          id: 'open-preview',
          group: 'View' as const,
          label: 'Open Preview',
          description: 'Show a website, local dev server or HTML file in the canvas',
          keywords: 'preview web view website localhost dev server design inspect',
          action: handleOpenPreview,
        }]
      : []),
    { id: 'open-terminal', group: 'View' as const, label: 'Open Terminal', description: 'The last terminal, or a new shell in the workspace (runs on the connected server)', keywords: 'shell console', action: handleOpenTerminal },
    { id: 'go-settings', group: 'Navigation', label: 'Open Settings',  description: 'Models, appearance, tools and more', keywords: 'preferences providers connectors mcp', shortcut: shortcut('settings'), action: () => openSettings('models') },
    { id: 'open-workspace', group: 'Navigation', label: 'Open workspace…', description: 'Add a folder as a workspace', keywords: 'folder project repo add', shortcut: shortcut('openWorkspace'), action: () => dispatchAppEvent(APP_EVENTS.openWorkspace) },
    { id: 'next-needs-you', group: 'Navigation', label: 'Next session that needs you', description: 'Jump to the next session waiting for an answer or a review', keywords: 'waiting attention ask question approve', shortcut: shortcut('nextNeedsYou'), action: () => openNextNeedsYou(router) },
    ...(isPhone ? [] : [{ id: 'go-dashboard', group: 'Navigation' as const, label: 'Open Dashboard', description: 'Every running session and the branch it works on', keywords: 'overview running agents sessions branches graph', action: () => { void router.navigate({ to: '/dashboard' }) } }]),
    { id: 'go-telemetry', group: 'Navigation', label: 'Open Usage', description: 'Spend, turns and traces by workspace and model', keywords: 'telemetry usage spend cost traces', action: () => openTelemetry() },
    // Remote control's two pages: each opens the page and starts nothing.
    { id: 'go-local-servers', group: 'Navigation', label: 'Open Local servers', description: 'This computer, the ones added by address, and your network', keywords: 'devices remote control computers switch computer server address local network lan qr scan', action: () => openSettings('local_servers') },
    { id: 'go-account-devices', group: 'Navigation', label: 'Open Account devices', description: "Your account's computers and phones", keywords: 'devices remote control connect your phone pair qr account mobile iphone scan sign in add a device', action: () => openSettings('account_devices') },
    // The first-run tips, on a new session: offered, then the new session shows them.
    { id: 'getting-started', group: 'Navigation', label: 'Getting started', description: 'A few tips for a new session', keywords: 'help tour tips start welcome intro learn', action: () => { useGettingStartedStore.getState().offer(); handleNewSession() } },
    { id: 'keyboard-shortcuts', group: 'Navigation', label: 'Keyboard shortcuts', description: 'Every shortcut, by where it works', keywords: 'keys hotkeys keybindings', shortcut: shortcut('shortcutsHelp'), action: () => useUIStore.getState().toggleShortcutsHelp() },
    {
      // Theme and text size on one page (they were two commands).
      id: 'appearance',
      group: 'View',
      label: 'Appearance…',
      description: `Theme and text size. Now: ${THEME_OPTIONS.find((o) => o.value === theme)?.label ?? 'System'}, ${TEXT_SIZES.find((size) => size.value === textSize)?.label ?? 'Default'}`,
      keywords: 'theme color mode system light dark text size font zoom bigger smaller density',
      page: {
        placeholder: 'Theme or text size…',
        commands: [
          ...THEME_OPTIONS.map(({ value, label }) => ({
            id: `theme-${value}`,
            group: 'Theme',
            label,
            description: `${value === 'system' ? 'Follow the system appearance' : `Use the ${value} theme`}${value === theme ? ' · Current' : ''}`,
            action: () => setTheme(value),
          })),
          ...TEXT_SIZES.map(({ value, label }) => ({
            id: `text-size-${value}`,
            group: 'Text size',
            label,
            description: value === textSize ? 'Current' : undefined,
            action: () => setTextSize(value),
          })),
        ],
      },
      action: () => {},
    },
    { id: 'reset-layout', group: 'View', label: 'Reset layout', description: 'Sidebar and canvas sizes back to their defaults', keywords: 'restore default width panels', action: () => useLayoutStore.getState().resetLayout() },
    // A phone's chat already fills its screen.
    ...(isPhone
      ? []
      : [{
          id: 'chat-width',
          group: 'View' as const,
          label: fullWidth ? 'Standard-width chat' : 'Full-width chat',
          description: fullWidth ? 'Back to the reading width' : 'Let the chat fill its panel',
          keywords: 'chat width full wide standard narrow column table',
          action: () => setChatWidth(fullWidth ? 'standard' : 'full'),
        }]),
    {
      id: 'toggle-reader-mode',
      group: 'View',
      label: 'Toggle simple view',
      description: readerMode
        ? 'Detail is Simple · show every step and number again'
        : 'Detail is Full · show answers and fold the work',
      // The setting's earlier names: Transcript, Detailed / Reader.
      keywords: 'detail full reader mode transcript compact detailed summary',
      action: toggleReaderMode,
    },
    // Desktop only: the native ⌘R accelerator was dropped so a stray key
    // press cannot wipe a live turn's UI state; browsers keep their own reload.
    ...(isTauri
      ? [{ id: 'reload-window', group: 'View', label: 'Reload window', description: 'Reload the app UI (the server and running turns are unaffected)', action: () => window.location.reload() }]
      : []),
  ], [shortcut, isTauri, isPhone, router, toggleRunPicker, toggleScheduler, handleWorkspaceFiles, handleOpenGit, handleOpenHistory, handleToggleDockMaximized, handleFindInSession, handleOpenPlan, hasPlan, planAwaitingReview, handleOpenPreview, handleOpenSideQuestions, goal, handleSidebarToggle, handleNewSession, handleOpenTerminal, openSettings, theme, setTheme, readerMode, toggleReaderMode, textSize, setTextSize, fullWidth, setChatWidth])
}
