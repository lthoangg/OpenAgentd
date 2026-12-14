/**
 * Window events for chat-shell actions that have no keyboard shortcut.
 *
 * Native menu commands reach shortcut-backed actions by synthesizing the key
 * (``dispatchAppShortcut``); these events cover the rest, so the menu does
 * not need a key binding just to be routable.
 */
export const APP_EVENTS = {
  toggleScheduler: 'oa:toggle-scheduler',
  // Opens without toggling, e.g. on the task ``useUIStore.focusScheduledTask`` named.
  openScheduler: 'oa:open-scheduler',
  openWorkspace: 'oa:open-workspace',
  // Start a new session without a key press (Settings → About, while Settings still blocks keys).
  newSession: 'oa:new-session',
  // ⌘⇧F and the sidebar's search: reveal the sidebar and focus its search.
  searchSessions: 'oa:search-sessions',
  // Open Terminal (no key): the last terminal, or a new shell.
  openTerminal: 'oa:open-terminal',
  // A transcript plan-review card or ``plan`` row asks for the session plan.
  openPlan: 'oa:open-plan',
  // View menu: layout commands (their keys match physical codes or Control).
  resetLayout: 'oa:reset-layout',
  // Show the Review panel (a plugin's panel was asked for; the dock opens its tab).
  openReviewPanel: 'oa:open-review-panel',
  // The Dashboard's branch menu: the open session's changes in the canvas.
  openChanges: 'oa:open-changes',
} as const

export type AppEvent = (typeof APP_EVENTS)[keyof typeof APP_EVENTS]

export function dispatchAppEvent(event: AppEvent): void {
  window.dispatchEvent(new Event(event))
}
