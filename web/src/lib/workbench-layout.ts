/**
 * Stage layout geometry for the desktop app (design/redesign.md → Stage layout).
 *
 * Pure functions only: the persisted values live in ``useLayoutStore`` and
 * the measured widths come from the shell. Keeping the math here lets the
 * sidebar and the canvas agree on one budget instead of each querying the
 * other's DOM node while rendering.
 *
 *   stage: 8 ┌ sidebar ┐ 8 ┌ chat (≥ 520) ┐ 8 ┌ canvas ┐ 8
 *            268 (220-360)                   470 (360 to 60% of the window)
 *
 * The 8px between two panels belongs to the panel that can close (the
 * sidebar's right edge, the canvas's left edge), so a closed panel leaves no
 * gap behind. The widths below are the panels' own; ``STAGE_GAP`` is added
 * where a column holds its gap.
 *
 * Narrow windows: from 1280px all three sit side by side; from 1024px
 * opening the canvas folds the sidebar into a drawer over the chat; below
 * 1024px one panel at a time (the sidebar a drawer, the canvas over the chat).
 */

/** The stage's gap between panels and around its edge. */
export const STAGE_GAP = 8
/** Below this window width one panel shows at a time. */
export const STAGE_ONE_PANEL_BELOW = 1024
/** From this window width the sidebar stays beside an open canvas. */
export const STAGE_ALL_PANELS_FROM = 1280

export const SIDEBAR_DEFAULT_WIDTH = 268
export const SIDEBAR_MIN_WIDTH = 220
export const SIDEBAR_MAX_WIDTH = 360
/** Viewports at least this wide open with the sidebar expanded on first run. */
const SIDEBAR_AUTO_EXPAND_MIN_VIEWPORT = STAGE_ALL_PANELS_FROM
/**
 * A touch tablet opens with it from here instead: an iPad in landscape is
 * 1180-1194px wide, and iPadOS apps keep their sidebar showing there.
 */
export const SIDEBAR_AUTO_EXPAND_MIN_VIEWPORT_TOUCH = 1180

/** The narrowest window that opens with the sidebar expanded on first run. */
export function sidebarAutoExpandFrom(touchFirst: boolean): number {
  return touchFirst ? SIDEBAR_AUTO_EXPAND_MIN_VIEWPORT_TOUCH : SIDEBAR_AUTO_EXPAND_MIN_VIEWPORT
}

/** Narrowest the chat panel gets beside the sidebar and the canvas. */
export const CHAT_MIN_WIDTH = 520
export const DOCK_MIN_WIDTH = 360
export const DOCK_DEFAULT_WIDTH = 470
/** What it opens at for a plan or a diff, which are read, until you size it yourself. */
export const DOCK_READING_WIDTH = 620
/** The canvas takes at most this share of the window. */
export const DOCK_MAX_WINDOW_SHARE = 0.6

/** Keyboard resize steps for panel separators. */
export const RESIZE_KEY_STEP = 16
export const RESIZE_KEY_STEP_LARGE = 64

type DockMode = 'side' | 'overlay'

export interface DockLayout {
  mode: DockMode
  /** The panel's own width, without the gap before it. */
  width: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * First-run default: expanded on wide windows (at least
 * ``sidebarAutoExpandFrom``), collapsed otherwise.
 */
export function resolveSidebarCollapsed(stored: boolean | null | undefined, wideViewport: boolean): boolean {
  if (typeof stored === 'boolean') return stored
  return !wideViewport
}

/** What the open sidebar leaves the center: the chat, plus the canvas beside it. */
export interface SidebarContext {
  /** The canvas is open (desktop): the center must fit it beside the chat. */
  dockOpen?: boolean
}

/** The stage's own padding, left and right. */
const STAGE_EDGES = STAGE_GAP * 2

function centerReserve({ dockOpen = false }: SidebarContext): number {
  return CHAT_MIN_WIDTH + (dockOpen ? STAGE_GAP + DOCK_MIN_WIDTH : 0)
}

/**
 * Whether the sidebar is a drawer over the chat instead of a panel beside
 * it: below ``STAGE_ONE_PANEL_BELOW`` always; below
 * ``STAGE_ALL_PANELS_FROM`` while the canvas is open (opening it folds the
 * sidebar, and ⌘B brings it back over the chat); and whenever the sidebar
 * at its narrowest would leave the chat (and an open canvas) short.
 */
export function sidebarIsDrawer(viewportWidth: number, context: SidebarContext = {}): boolean {
  if (viewportWidth < STAGE_ONE_PANEL_BELOW) return true
  if (context.dockOpen && viewportWidth < STAGE_ALL_PANELS_FROM) return true
  return viewportWidth - STAGE_EDGES - SIDEBAR_MIN_WIDTH - STAGE_GAP < centerReserve(context)
}

/**
 * Largest sidebar that still leaves room for the chat and, unless told the
 * canvas is closed, a canvas beside it.
 */
export function sidebarMaxWidth(viewportWidth: number, { dockOpen = true }: SidebarContext = {}): number {
  return clamp(viewportWidth - STAGE_EDGES - STAGE_GAP - centerReserve({ dockOpen }), SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH)
}

export function clampSidebarWidth(width: number, viewportWidth: number, context?: SidebarContext): number {
  const safe = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH
  return Math.round(clamp(safe, SIDEBAR_MIN_WIDTH, sidebarMaxWidth(viewportWidth, context)))
}

/**
 * The widest the canvas gets: 60% of the window, and never so wide that the
 * chat beside it (``centerWidth`` holds both and the gap between them) drops
 * under its minimum.
 */
export function dockMaxWidth(centerWidth: number, viewportWidth: number): number {
  return Math.max(DOCK_MIN_WIDTH, Math.min(Math.floor(viewportWidth * DOCK_MAX_WINDOW_SHARE), centerWidth - CHAT_MIN_WIDTH - STAGE_GAP))
}

/** The canvas's width beside the chat: the remembered ``width``, clamped to the limits. */
export function sideDockWidth(centerWidth: number, width: number, viewportWidth: number): number {
  const center = Math.max(0, Math.round(centerWidth))
  const safe = Number.isFinite(width) && width > 0 ? width : DOCK_DEFAULT_WIDTH
  return Math.round(clamp(safe, DOCK_MIN_WIDTH, dockMaxWidth(center, viewportWidth)))
}

/**
 * Whether the canvas covers the chat instead of sitting beside it:
 * maximized, below ``STAGE_ONE_PANEL_BELOW`` (one panel at a time), or when
 * the center cannot hold both. The shell reads this alone (to make the chat
 * inert) so it can skip re-rendering on every center-width change; the
 * canvas resolves the full geometry itself.
 */
export function dockOverlaysChat(centerWidth: number, maximized: boolean, viewportWidth: number): boolean {
  if (maximized || viewportWidth < STAGE_ONE_PANEL_BELOW) return true
  return Math.max(0, Math.round(centerWidth)) < CHAT_MIN_WIDTH + STAGE_GAP + DOCK_MIN_WIDTH
}

/**
 * Resolve the canvas's geometry. ``overlay`` covers the chat: maximized, or
 * a window too narrow for the two side by side.
 */
export function resolveDockLayout({
  centerWidth,
  width,
  maximized,
  viewportWidth,
}: {
  centerWidth: number
  /** The remembered canvas width. */
  width: number
  maximized: boolean
  viewportWidth: number
}): DockLayout {
  const center = Math.max(0, Math.round(centerWidth))
  if (dockOverlaysChat(center, maximized, viewportWidth)) {
    return { mode: 'overlay', width: center }
  }
  return { mode: 'side', width: sideDockWidth(center, width, viewportWidth) }
}

/** Where each panel sits at a window width (design/redesign.md → Narrow windows). */
export interface StagePanels {
  /** ``beside``: a panel of its own; ``drawer``: shown only over the chat. */
  sidebar: 'beside' | 'drawer'
  /** ``beside`` the chat, ``over`` it, or ``closed``. */
  canvas: 'beside' | 'over' | 'closed'
}

/**
 * The stage at ``viewportWidth`` with the canvas open or not: the rules the
 * shell's hooks apply one by one, in one place to read and test. The center
 * is what the sidebar leaves (its default width while it is beside).
 */
export function stagePanels(viewportWidth: number, { canvasOpen, sidebarWidth = SIDEBAR_DEFAULT_WIDTH, sidebarShown = true }: {
  canvasOpen: boolean
  sidebarWidth?: number
  /** The user has not hidden the sidebar (⌘B). */
  sidebarShown?: boolean
}): StagePanels {
  const sidebar = sidebarIsDrawer(viewportWidth, { dockOpen: canvasOpen }) ? 'drawer' : 'beside'
  if (!canvasOpen) return { sidebar, canvas: 'closed' }
  const sidebarRoom = sidebar === 'beside' && sidebarShown ? clampSidebarWidth(sidebarWidth, viewportWidth) + STAGE_GAP : 0
  const center = viewportWidth - STAGE_EDGES - sidebarRoom
  return { sidebar, canvas: dockOverlaysChat(center, false, viewportWidth) ? 'over' : 'beside' }
}
