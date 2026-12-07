// Not compiled, as when this code was part of Sidebar, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
/**
 * The sidebar column's frame: its width (stored, clamped to the window, and
 * dragged by the resize edge), the desktop slide when it shows or hides, and
 * the phone drawer's motion.
 */
import { useCallback } from 'react'
import { PANEL_SLIDE_MS, type LiveWidth } from '@/components/ResizableAside'
import { useDrawerMotion } from '@/hooks/use-drawer-motion'
import { useReducedMotion } from '@/hooks/useReducedMotion'
import { useToggleTween } from '@/hooks/useToggleTween'
import { useViewportWidth } from '@/hooks/use-viewport-width'
import { DURATIONS_S } from '@/lib/motion'
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
  STAGE_GAP,
  clampSidebarWidth,
  sidebarMaxWidth,
} from '@/lib/workbench-layout'
import { useLayoutStore } from '@/stores/useLayoutStore'

/** Hiding: the panel leaves (``data-stage-slide="out"``) at its width this long. */
const LEAVE_MS = DURATIONS_S.fast * 1000

/**
 * Whether the sidebar's column holds its room beside the chat: at once when
 * it shows, and until its leave is over when it hides, the moment the chat
 * reflows. What sits in the chat because the sidebar is hidden (the header's
 * sidebar buttons) follows this, so it moves with the chat, not before it.
 */
export function useSidebarHoldsRoom(shown: boolean): boolean {
  const leaving = useToggleTween(shown, LEAVE_MS) && !shown
  return shown || leaving
}

export function useSidebarFrame({
  isMobile,
  isPage,
  desktopCollapsed,
  drawer,
  dockOpen,
  mobileOpen,
}: {
  isMobile: boolean
  /** The phone's Sessions page, which fills its layer and does not move. */
  isPage: boolean
  desktopCollapsed: boolean
  drawer: boolean
  dockOpen: boolean
  mobileOpen: boolean
}) {
  const prefersReducedMotion = useReducedMotion()
  // Width is persisted in the layout store and clamped against the window so
  // the chat and a side-by-side dock always keep their minimums. A drawer
  // covers the chat, so it only has to leave the chat visible beside it.
  const viewportWidth = useViewportWidth()
  const widthContext = { dockOpen: dockOpen && !drawer }
  // On the desktop stage the column holds the gap at the panel's right
  // (StageLayout), so the resize edge sits in the gap: the column's numbers
  // carry it, the stored width is the panel's.
  const gap = isMobile ? 0 : STAGE_GAP
  const storedSidebarWidth = useLayoutStore((s) => s.sidebarWidth)
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth)
  const commitSidebarWidth = useCallback((width: number) => setSidebarWidth(width - gap), [gap, setSidebarWidth])
  const resetSidebarWidth = useCallback(() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH), [setSidebarWidth])
  const sidebarResize = {
    width: clampSidebarWidth(storedSidebarWidth, viewportWidth, widthContext) + gap,
    min: SIDEBAR_MIN_WIDTH + gap,
    max: sidebarMaxWidth(viewportWidth, widthContext) + gap,
    edge: 'right' as const,
    onCommit: commitSidebarWidth,
    onReset: resetSidebarWidth,
    detent: SIDEBAR_DEFAULT_WIDTH + gap,
    disabled: isMobile || desktopCollapsed,
    label: 'Resize sidebar',
  }
  // Desktop (⌘B, and the drawer of a 1024–1279 window): the panel moves on
  // transform and opacity (``data-stage-slide``), never its width. Showing
  // gives the column its width at once and the panel slides in at base;
  // hiding slides it out at fast while the column keeps its width, then
  // drops it in one step. The chat beside it reflows once either way.
  const sliding = useToggleTween(desktopCollapsed, desktopCollapsed ? LEAVE_MS : PANEL_SLIDE_MS) && !isMobile
  const leaving = sliding && desktopCollapsed
  const pinRows = !isMobile && (desktopCollapsed || sliding)
  // The phone drawer slides by ``translate`` (and its scrim fades) through
  // ``lib/drawer-motion``: an edge swipe writes it per frame without
  // re-rendering, and a release springs on with the finger's speed. Closed
  // sits 280px out so its shadow clears the edge.
  useDrawerMotion('sidebar', { open: mobileOpen, enabled: isMobile && !isPage, hidden: -280, reduced: prefersReducedMotion ?? false })
  const sidebarMotion = ({ width }: LiveWidth) => ({
    // The page fills its layer: no width of its own to animate.
    animate: isPage
      ? {}
      : isMobile
        ? { width: 'min(272px, calc(100vw - 2rem))' }
        : { width: desktopCollapsed && !leaving ? 0 : width },
    // Desktop sets the width as a style (no frame loop), in one step.
    transition: { duration: 0 },
    instantWidth: !isMobile,
    tweenWidth: false,
  })

  return {
    sidebarResize,
    sliding,
    pinRows,
    sidebarMotion,
    /** Desktop: the panel's ``data-stage-slide`` state. */
    stageSlide: isMobile ? undefined : desktopCollapsed ? 'out' as const : 'in' as const,
  }
}
