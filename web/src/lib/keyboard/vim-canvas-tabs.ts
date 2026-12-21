/**
 * The canvas's tab actions that Vim mode's tab keys call: the dock's own
 * next/previous tab step and position shortcuts (``useDockTabs``), the same
 * actions as the app's tab chords.
 *
 * The dock registers them while it is open with at least one tab, so a
 * closed or empty dock answers gt, gT and g1-g9 with nothing, exactly as
 * its chords do. Kept apart from the key table so the table reads only the
 * actions a mounted dock publishes.
 */

export interface VimCanvasTabActions {
  /** Move ``delta`` tabs along the strip, wrapping at both ends. */
  stepTabs: (delta: 1 | -1) => void
  /** Pick ``slot``: 1–8 is that position, 9 is the last tab. */
  openTab: (slot: number) => void
}

let activeTabs: VimCanvasTabActions | null = null

export function setVimCanvasTabActions(actions: VimCanvasTabActions | null): void {
  activeTabs = actions
}

/** Clear the registration only while it is still this dock's. */
export function clearVimCanvasTabActions(actions: VimCanvasTabActions): void {
  if (activeTabs === actions) activeTabs = null
}

export function vimCanvasTabActions(): VimCanvasTabActions | null {
  return activeTabs
}
