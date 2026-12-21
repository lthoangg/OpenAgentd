/**
 * The active Preview tab's page, which Vim mode asks to scroll or reload.
 *
 * The page runs on another origin, so only its own script can move it. The
 * tab in front registers here; a tab that is not in front registers nothing.
 * Kept apart from the key table, which imports it, so a caller holding only
 * the preview target does not import the mode's handlers; neither is on the
 * startup path.
 */

export interface VimPreviewTarget {
  /** Ask the page to scroll by ``lines`` text lines (negative up). */
  scrollByLines: (lines: number) => void
  /** Ask the page to scroll to its top or bottom edge (Vim gg and G). */
  scrollToEdge: (edge: 'top' | 'bottom') => void
  /** Reload the page through the preview's own reload command. */
  reload: () => void
}

let activePreview: VimPreviewTarget | null = null

export function setVimPreviewTarget(target: VimPreviewTarget | null): void {
  activePreview = target
}

/** Clear the registration only while it is still this tab's. */
export function clearVimPreviewTarget(target: VimPreviewTarget): void {
  if (activePreview === target) activePreview = null
}

export function vimPreviewTarget(): VimPreviewTarget | null {
  return activePreview
}
