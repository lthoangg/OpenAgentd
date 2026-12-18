/**
 * The active Preview tab's page, which Vim mode asks to scroll or reload.
 *
 * The page runs on another origin, so only its own script can move it. The
 * tab in front registers here; a tab that is not in front registers nothing.
 * Kept apart from ``vim-mode`` so the preview view does not pull the mode's
 * scroll helpers into its chunk.
 */

export interface VimPreviewTarget {
  /** The page's iframe, so a press inside it targets the preview. */
  frame: () => HTMLIFrameElement | null
  /** Ask the page to scroll by ``lines`` text lines (negative up). */
  scrollByLines: (lines: number) => void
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
