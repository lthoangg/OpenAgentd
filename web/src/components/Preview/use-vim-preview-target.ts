/**
 * Registers the Preview tab in front as Vim mode's scroll target.
 *
 * The previewed page runs on another origin, so the app cannot scroll it: this
 * hands ``lib/keyboard/vim-motion`` and ``vim-key-table`` the tab's iframe and the two commands it
 * sends (``scroll`` and the existing ``reload``). A tab that is not in front
 * registers nothing, so a key press always reaches the page being read.
 */
import { useEffect, useRef, type RefObject } from 'react'

import { clearVimPreviewTarget, setVimPreviewTarget } from '@/lib/keyboard/vim-preview'

export interface VimPreviewRegistration {
  /** This tab is the one in front and its preview is available. */
  active: boolean
  frame: RefObject<HTMLIFrameElement | null>
  /** Ask the page to scroll by text lines (negative up). */
  scrollByLines: (lines: number) => void
  reload: () => void
}

export function useVimPreviewTarget({ active, frame, scrollByLines, reload }: VimPreviewRegistration): void {
  // The command functions change every render; the registration does not.
  const latest = useRef({ frame, scrollByLines, reload })
  latest.current = { frame, scrollByLines, reload }
  useEffect(() => {
    if (!active) return undefined
    const target = {
      frame: () => latest.current.frame.current,
      scrollByLines: (lines: number) => latest.current.scrollByLines(lines),
      reload: () => latest.current.reload(),
    }
    setVimPreviewTarget(target)
    return () => clearVimPreviewTarget(target)
  }, [active])
}
