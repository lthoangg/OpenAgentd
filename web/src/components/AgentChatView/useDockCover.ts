/**
 * How the Review dock sits over the chat on desktop: beside it while the
 * center region fits both, over the whole chat (header, transcript and
 * composer) when it is too narrow or maximized: one panel at a time. Also
 * whether the dock stays mounted after a close and whether its first mount
 * slides in, focus handed back when it stops covering the chat, and the way
 * back to the chat from a covering canvas.
 */
import { useCallback, useRef, useState } from 'react'
import { onPanelSlideBeside, settledWidthBesidePanels } from '@/components/ResizableAside'
import { useElementWidthSelect } from '@/hooks/use-element-width'
import { useReturnFocusFromDock } from '@/hooks/use-dock-focus'
import { useViewportWidth } from '@/hooks/use-viewport-width'
import { dockOverlaysChat } from '@/lib/workbench-layout'
import { useLayoutStore } from '@/stores/useLayoutStore'

const isInReviewDock = (element: Element) => element.closest('[data-review-dock]') !== null

/**
 * Where the canvas stands against the chat, the one answer every flag here
 * is read from: hidden; a phone's sheet; beside the chat; or over the whole
 * chat, because it is maximized or because the center is too narrow for
 * both. A narrow center wins over maximize: back to the chat must hide the
 * canvas, since restoring it would still leave it covering.
 */
export type DockPlacement = 'closed' | 'sheet' | 'beside' | 'covers-maximized' | 'covers-narrow'

export function dockPlacement({ open, mobile, maximized, narrow }: {
  open: boolean
  mobile: boolean
  maximized: boolean
  narrow: boolean
}): DockPlacement {
  if (!open) return 'closed'
  if (mobile) return 'sheet'
  if (narrow) return 'covers-narrow'
  return maximized ? 'covers-maximized' : 'beside'
}

const coversChat = (placement: DockPlacement) => placement === 'covers-maximized' || placement === 'covers-narrow'

export function useDockCover({ workspace, workspacePanel, isMobile, returnFocusToComposer, closeDock }: {
  workspace: string | null
  /** The dock's open view; ``null`` while it is closed. */
  workspacePanel: string | null
  isMobile: boolean
  returnFocusToComposer: () => void
  /** Hides the canvas. */
  closeDock: () => void
}) {
  // Review dock geometry: a ratio of the center region (chat + dock), with a
  // maximized / narrow-window overlay that covers the chat instead of
  // squeezing it. The chat stays mounted underneath so its scroll position
  // and live stream survive a maximize round-trip. The dock measures the
  // center itself; the shell subscribes to one bit so a sidebar tween or a
  // window drag does not re-render this whole tree every frame.
  const centerRef = useRef<HTMLDivElement>(null)
  // The shell only needs to know when the split stops fitting (or the
  // window is narrow enough for one panel at a time).
  const viewportWidth = useViewportWidth()
  const isCenterTooNarrow = useCallback((width: number) => dockOverlaysChat(width, false, viewportWidth), [viewportWidth])
  const centerTooNarrow = useElementWidthSelect(
    centerRef,
    isCenterTooNarrow,
    settledWidthBesidePanels,
    // Decided in the commit a sidebar slide starts, as the dock's mode is.
    onPanelSlideBeside,
  )
  const dockMaximized = useLayoutStore((s) => s.dockMaximized)
  // After its first open the dock stays mounted, closed or not, so its tabs
  // and their live content (preview pages, unsent comments) survive a close.
  const dockOpen = workspacePanel !== null
  const [dockKept, setDockKept] = useState(dockOpen)
  if (dockOpen && !dockKept) setDockKept(true)
  // Closed when this view mounted: the dock's first mount is the show
  // toggle (or the agent opening a view), so it slides in like a later open.
  const [dockSlidesIn] = useState(!dockOpen)
  // Over a narrow chat or maximized, the canvas covers the whole chat panel,
  // composer included: one panel answers at a time, and the chat comes back
  // from the canvas's "‹ chat title". What it covers stays mounted, inert.
  const placement = dockPlacement({
    open: Boolean(workspace) && workspacePanel !== null,
    mobile: isMobile,
    maximized: dockMaximized,
    narrow: centerTooNarrow,
  })
  const chatCoveredByDock = coversChat(placement)
  // Back to the chat: a maximized canvas over a chat with room for both is
  // restored beside it; one that covers because the window is narrow hides,
  // and forgets a maximize, so the next open does not cover again by it.
  const backToChat = useCallback(() => {
    const { dockMaximized: maximized, setDockMaximized } = useLayoutStore.getState()
    switch (placement) {
      case 'covers-maximized':
        setDockMaximized(false)
        break
      case 'covers-narrow':
        if (maximized) setDockMaximized(false)
        closeDock()
        break
      default:
        break
    }
  }, [placement, closeDock])
  // The dock claims focus while it covers the chat; give it back when it
  // closes or uncovers the chat so it is never left on <body>.
  useReturnFocusFromDock({
    open: workspacePanel !== null,
    covered: chatCoveredByDock,
    enabled: !isMobile,
    isInDock: isInReviewDock,
    onReturn: returnFocusToComposer,
  })

  return { centerRef, dockOpen, dockKept, dockSlidesIn, chatCoveredByDock, backToChat }
}
