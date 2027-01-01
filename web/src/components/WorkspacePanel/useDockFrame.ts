/**
 * The Review dock's frame: how it opens, closes, sizes and slides, apart
 * from what it shows.
 *
 * Desktop geometry is the remembered canvas width in ``side`` mode (with
 * the stage gap before it, inside the column), or the whole center in
 * ``overlay`` mode (maximized, or a window too narrow for a side-by-side
 * split). Desktop sets the width as a style and slides it while showing
 * (``base``), hiding (``fast``), maximizing or beside a sliding sidebar;
 * the body keeps its open width, held to the column's edge beside the chat
 * (the one that moves), so the panel slides in and out with it. Under
 * reduced motion the width cuts and the panel fades (``data-stage-slide``).
 * A drag-resize is instant. The mobile sheet and the phone's page
 * follow an edge swipe through the drawer driver instead. A closed dock
 * parks, hidden and inert, once its close tween is done. Showing, hiding
 * and parking are one machine (``dock-frame-state``).
 */
import { useEffect, useLayoutEffect, useReducer, useState } from 'react'
import { useDrawerMotion } from '@/hooks/use-drawer-motion'
import { useElementWidth } from '@/hooks/use-element-width'
import { useToggleTween } from '@/hooks/useToggleTween'
import { useViewportWidth } from '@/hooks/use-viewport-width'
import {
  PANEL_LEAVE_MS,
  PANEL_SLIDE_MS,
  onPanelSlideBeside,
  settledWidthBesidePanels,
  usePanelSlideBeside,
  type LiveWidth,
} from '@/components/ResizableAside'
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MIN_WIDTH,
  DOCK_READING_WIDTH,
  STAGE_GAP,
  dockMaxWidth,
  resolveDockLayout,
  sideDockWidth,
  type DockLayout,
} from '@/lib/workbench-layout'
import { DURATIONS_S, EASINGS } from '@/lib/motion'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { dockFrameAt, dockFrameStep, dockOpenOf, dockParked, dockShown, dockSliding } from './dock-frame-state'
import { usePhonePageWidth } from './usePhonePageWidth'

/** A closed dock parks (hidden, inert) once its close tween (0.22 s) is done. */
const PARK_AFTER_MS = 260
/** A phone's page leaves on the drawer spring, which takes about half a second to come to rest. */
const PHONE_PARK_AFTER_MS = 500
/** px a narrow mouse window's drawer slides (the phone's page slides its whole width). */
const DRAWER_TRAVEL_PX = 272
/** A desktop panel's leave: its width slides shut (reduced motion: it fades at its width) this long. */
const LEAVE_MS = PANEL_LEAVE_MS

export function useDockFrame({
  open,
  mobile,
  phone,
  slideIn,
  centerRef,
  centerWidth,
  reading,
  prefersReducedMotion,
}: {
  open: boolean
  mobile: boolean
  /** A phone (touch and narrow): the dock is a page pushed over the chat. */
  phone: boolean
  /** Mounted by the show toggle: slide in from 0 like a later open. */
  slideIn: boolean
  centerRef: React.RefObject<HTMLElement | null>
  centerWidth?: number
  /** The tab on show is a plan or a diff. */
  reading: boolean
  prefersReducedMotion: boolean | null
}) {
  const phonePageWidth = usePhonePageWidth(phone)
  // Showing, hiding and parking (dock-frame-state). Mounted by the toggle
  // on desktop, it lays out one frame at 0 wide first.
  const [dockFrame, send] = useReducer(dockFrameStep, { open, entering: slideIn && open && !mobile }, dockFrameAt)
  // Follows ``open`` in render, so the width and its transition land in one commit.
  if (dockOpenOf(dockFrame) !== open) send({ type: open ? 'show' : 'hide' })
  // Layout is flushed before the second render: the width slides from 0.
  useLayoutEffect(() => {
    if (dockFrame.kind !== 'entering') return
    void document.body.getBoundingClientRect()
    send({ type: 'laid_out' })
  }, [dockFrame.kind])
  // A slide runs for a fixed time, as the CSS transition does.
  useEffect(() => {
    if (dockFrame.kind !== 'opening' && dockFrame.kind !== 'closing') return
    const timer = window.setTimeout(() => send({ type: 'settled' }), dockFrame.kind === 'opening' ? PANEL_SLIDE_MS : LEAVE_MS)
    return () => window.clearTimeout(timer)
  }, [dockFrame])
  // Hidden: parked once the close is done, timed from the hide.
  const hidden = dockFrame.kind === 'closing' || dockFrame.kind === 'closed'
  useEffect(() => {
    if (!hidden) return
    const timer = window.setTimeout(() => send({ type: 'park' }), phone ? PHONE_PARK_AFTER_MS : PARK_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [hidden, phone])
  const parked = dockParked(dockFrame)
  const shownOpen = dockShown(dockFrame)
  // Only while the width slides, and while closed, is the body pinned to the
  // open width; any other width change moves the body with the dock's edge.
  const sliding = dockSliding(dockFrame) && !mobile
  // Closing: the width slides shut at fast. Under reduced motion the panel
  // fades at its open width, then the width drops in one step.
  const leaving = dockFrame.kind === 'closing' && !mobile
  const reduced = prefersReducedMotion ?? false

  // ── Geometry ───────────────────────────────────────────────────────────────
  // A plan or a diff widens a canvas nobody has sized, and it stays wide
  // for the tabs shown after it: a width per tab would move the chat's text
  // on every switch. The next open starts over.
  const [readingWidth, setReadingWidth] = useState(reading)
  if (open && reading && !readingWidth) setReadingWidth(true)
  else if (parked && readingWidth) setReadingWidth(false)
  const defaultWidth = readingWidth ? DOCK_READING_WIDTH : DOCK_DEFAULT_WIDTH
  const storedWidth = useLayoutStore((s) => s.dockWidth)
  const dockWidth = storedWidth === DOCK_DEFAULT_WIDTH ? defaultWidth : storedWidth
  const readingSliding = useToggleTween(readingWidth, PANEL_SLIDE_MS) && !mobile
  const dockMaximized = useLayoutStore((s) => s.dockMaximized)
  // Maximize, restore and Escape slide the width like open and close; a
  // drag-resize never sets this, so it stays instant.
  const maximizeSliding = useToggleTween(dockMaximized, PANEL_SLIDE_MS) && !mobile
  // The sidebar showing or hiding changes the center: re-measured in the
  // commit its slide starts, the dock slides to its new width alongside it,
  // on the same curve, and the chat between them moves in one motion.
  const measuredCenter = useElementWidth(centerRef, settledWidthBesidePanels, onPanelSlideBeside)
  const besideSliding = usePanelSlideBeside(centerRef) && !mobile
  const center = centerWidth ?? measuredCenter
  const viewportWidth = useViewportWidth()
  const liveLayout = resolveDockLayout({ centerWidth: center, width: dockWidth, maximized: dockMaximized, viewportWidth })
  // A dock that was beside the chat closes beside it. Closing frees room the
  // sidebar may take at once (its clamp leaves an open dock 340px), which can
  // drop the center under the side-by-side minimum mid-slide: switching to
  // the overlay then would pull the dock out of the row, snap the chat to
  // full width and slide the dock over it.
  const [openMode, setOpenMode] = useState(liveLayout.mode)
  if (open && openMode !== liveLayout.mode) setOpenMode(liveLayout.mode)
  const layout: DockLayout = !open && openMode === 'side' && liveLayout.mode === 'overlay' && !dockMaximized
    ? { mode: 'side', width: sideDockWidth(center, dockWidth, viewportWidth) }
    : liveLayout
  const overlay = !mobile && layout.mode === 'overlay'
  // Beside the chat the column holds the stage gap before the panel, so the
  // resize edge sits in the gap; its numbers are the column's, the stored
  // width the panel's.
  const gap = overlay || mobile ? 0 : STAGE_GAP
  // The default width a drag snaps onto: where a double-click puts the edge.
  const dockDetent = sideDockWidth(center, defaultWidth, viewportWidth) + gap
  const dockResize = {
    width: layout.width + gap,
    min: DOCK_MIN_WIDTH + gap,
    max: dockMaxWidth(center, viewportWidth) + gap,
    edge: 'left' as const,
    detent: dockDetent,
    onCommit: (width: number) => useLayoutStore.getState().setDockWidth(width - gap),
    onReset: () => useLayoutStore.getState().resetDockWidth(),
    disabled: mobile || overlay || !open,
    label: 'Resize canvas',
  }
  // Desktop sets the width as a style and slides it only while showing or
  // hiding (never for a drag or a window resize). Closed or sliding, the
  // body keeps its open width, clipped rather than reflowed, so it rides
  // the moving edge.
  // The phone sheet follows an edge swipe by ``translate`` (see
  // ``lib/drawer-motion``): no re-render per frame, and a release springs on
  // with the finger's speed. A narrow mouse window's drawer fades (below) as it
  // slides 272px; a phone's page is opaque and slides its whole width, in from
  // the right when the toggle mounts it.
  useDrawerMotion('workspace-panel', {
    open: shownOpen,
    enabled: mobile,
    hidden: phone ? phonePageWidth : DRAWER_TRAVEL_PX,
    reduced: prefersReducedMotion ?? false,
    // The phone's page is a stage surface: a fast fade under reduced motion.
    reducedFade: phone,
    slideIn: phone && slideIn,
  })
  const dockMotion = ({ width, isResizing }: LiveWidth) => ({
    // A phone's page has nothing for framer to animate: the drawer driver slides it.
    animate: phone
      ? {}
      : !shownOpen
        ? (mobile ? { opacity: 0 } : { width: leaving && reduced ? (overlay ? layout.width : width) : 0 })
        : !mobile
          ? { width: overlay ? layout.width : width }
          : { opacity: 1 },
    transition: { duration: !mobile || isResizing || prefersReducedMotion ? 0.01 : DURATIONS_S.base, ease: EASINGS.inOut },
    // The body is the panel, inside the stage gap the column holds: pinned
    // at the column's width it overhung the gap and shifted once unpinned.
    pinWidth: !mobile && (!open || sliding || maximizeSliding || readingSliding) ? (overlay ? layout.width : width - gap) : undefined,
    instantWidth: !mobile,
    tweenWidth: sliding && !reduced
      ? (shownOpen ? true : 'leave' as const)
      : maximizeSliding || readingSliding || besideSliding,
  })
  // The toggle is meaningless while a narrow window already forces overlay.
  const maximizeState = mobile || (overlay && !dockMaximized) ? null : dockMaximized

  return {
    parked,
    shownOpen,
    sliding,
    /** Desktop: the panel's ``data-stage-slide`` state. */
    stageSlide: mobile ? undefined : shownOpen ? 'in' as const : 'out' as const,
    dockMaximized,
    overlay,
    /** The column holds the stage gap before the panel (beside the chat):
     *  while open, and while it fades out under reduced motion. It slides
     *  with the width, so the chat never steps by the gap. */
    besideGap: gap > 0 && (shownOpen || (leaving && reduced)),
    dockResize,
    dockMotion,
    maximizeState,
  }
}
