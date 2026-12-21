/**
 * The session switcher action Vim mode's H and L call: moving to the
 * previous or next top-level session in the sidebar's session list through
 * the same open action as a sidebar row (``useSessionActions``).
 *
 * The sidebar registers it while mounted, so without that switcher the keys
 * do nothing. Kept apart from the key table so the table reads only the
 * action the switcher publishes.
 */

export interface VimSessionActions {
  /** Move ``delta`` sessions along the list, wrapping at both ends. */
  stepSessions: (delta: 1 | -1) => void
}

let activeSessions: VimSessionActions | null = null

export function setVimSessionActions(actions: VimSessionActions | null): void {
  activeSessions = actions
}

/** Clear the registration only while it is still this sidebar's. */
export function clearVimSessionActions(actions: VimSessionActions): void {
  if (activeSessions === actions) activeSessions = null
}

export function vimSessionActions(): VimSessionActions | null {
  return activeSessions
}
