/**
 * Registers the Preview tab in front as Vim mode's scroll target.
 *
 * The previewed page runs on another origin, so the app cannot scroll it: this
 * hands ``lib/keyboard/vim-motion`` and ``vim-key-table`` the two commands it
 * sends (``scroll`` and the existing ``reload``). A tab that is not in front
 * registers nothing, so a key press always reaches the page being read.
 */
import { useEffect, useRef } from 'react'

import { clearVimPreviewTarget, setVimPreviewTarget } from '@/lib/keyboard/vim-preview'

export interface VimPreviewRegistration {
  /** This tab is the one in front and its preview is available. */
  active: boolean
  /** Ask the page to scroll by text lines (negative up). */
  scrollByLines: (lines: number) => void
  /** Ask the page to scroll to its top or bottom edge. */
  scrollToEdge: (edge: 'top' | 'bottom') => void
  reload: () => void
}

export function useVimPreviewTarget({ active, scrollByLines, scrollToEdge, reload }: VimPreviewRegistration): void {
  // The command functions change every render; the registration does not.
  const latest = useRef({ scrollByLines, scrollToEdge, reload })
  latest.current = { scrollByLines, scrollToEdge, reload }
  useEffect(() => {
    if (!active) return undefined
    const target = {
      scrollByLines: (lines: number) => latest.current.scrollByLines(lines),
      scrollToEdge: (edge: 'top' | 'bottom') => latest.current.scrollToEdge(edge),
      reload: () => latest.current.reload(),
    }
    setVimPreviewTarget(target)
    return () => clearVimPreviewTarget(target)
  }, [active])
}
