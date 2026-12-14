import { defineMachine } from '@/utils/machine'

/**
 * The one surface floating over the app (``useUIStore.uiOverlay``): the
 * Automations overlay, the run picker, the composer's "+" menu, the command
 * palette, Quick Open, Usage, or the keyboard shortcuts sheet. At most one is
 * open, so opening any of them replaces the one that was.
 *
 * What a surface opens with lives in its state and goes when it closes: the
 * run menu that is open (model, thinking or account; opening another moves
 * there), the "+" menu's section, the palette's page (and the
 * key that remounts it when it is sent to another page while open), Quick
 * Open's query. Each is read once, as the surface mounts.
 *
 * The "+" menu is one of them: opening it closes any other, and opening any
 * other closes it (it was paired with the run picker only).
 */
export type RunPickerFocus = 'model' | 'thinking' | 'account'
export type PlusMenuSection = 'mcp'

export type Overlay =
  | { kind: 'none' }
  | { kind: 'scheduler' }
  | { kind: 'runPicker'; focus: RunPickerFocus }
  | { kind: 'plusMenu'; section: PlusMenuSection | null }
  | { kind: 'palette'; page: string[]; key: number }
  | { kind: 'quickOpen'; query: string }
  | { kind: 'telemetry' }
  | { kind: 'shortcutsHelp' }

export type OverlayKind = Exclude<Overlay['kind'], 'none'>

/** A surface to open, as asked for: the palette's key is the machine's to set. */
export type OverlayTarget = Exclude<Overlay, { kind: 'none' | 'palette' }> | { kind: 'palette'; page: string[] }

export type OverlayEvent =
  | { type: 'open'; to: OverlayTarget }
  /** Closes ``to``'s surface when it is the one open, else opens it. */
  | { type: 'toggle'; to: OverlayTarget }
  /** The palette on a page; closes it when it is already open there. */
  | { type: 'openPaletteAt'; page: string[] }
  | { type: 'close'; kind: OverlayKind }
  | { type: 'closeAll' }
  /** Usage was asked for: it comes forward wherever it opens, so the rest step aside. */
  | { type: 'usageRequested' }

export const NO_OVERLAY: Overlay = { kind: 'none' }

const samePage = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i])

function open(from: Overlay, to: OverlayTarget): Overlay {
  if (to.kind !== 'palette') return to
  // Sent to a page while open, the palette remounts there (a new key).
  return { kind: 'palette', page: to.page, key: from.kind === 'palette' ? from.key + 1 : 0 }
}

type Moves = { [T in OverlayEvent['type']]: (state: Overlay, event: Extract<OverlayEvent, { type: T }>) => Overlay }

/** Every surface takes every event the same way: which one is open only decides toggles and closes. */
const EVERY: Moves = {
  open: (s, e) => open(s, e.to),
  toggle: (s, e) => (s.kind === e.to.kind ? NO_OVERLAY : open(s, e.to)),
  openPaletteAt: (s, e) => (s.kind === 'palette' && samePage(s.page, e.page) ? NO_OVERLAY : open(s, { kind: 'palette', page: e.page })),
  // A surface closing itself after another replaced it: nothing to do.
  close: (s, e) => (s.kind === e.kind ? NO_OVERLAY : s),
  closeAll: () => NO_OVERLAY,
  usageRequested: (s) => (s.kind === 'telemetry' ? s : NO_OVERLAY),
}

export const overlayMachine = defineMachine<Overlay, OverlayEvent>('overlay', {
  none: EVERY,
  scheduler: EVERY,
  runPicker: EVERY,
  plusMenu: EVERY,
  palette: EVERY,
  quickOpen: EVERY,
  telemetry: EVERY,
  shortcutsHelp: EVERY,
})

export const overlayOpen = (s: Overlay, kind: OverlayKind): boolean => s.kind === kind

/** A store that holds the overlay (``useUIStore``). */
export interface HoldsOverlay {
  uiOverlay: Overlay
}

/** Whether ``kind`` is the surface open over the app. */
export const isOverlayOpen = (s: HoldsOverlay, kind: OverlayKind): boolean => s.uiOverlay.kind === kind

const ROOT_PAGE: string[] = []

export const runPickerFocusOf = (s: Overlay): RunPickerFocus => (s.kind === 'runPicker' ? s.focus : 'model')
export const plusMenuSectionOf = (s: Overlay): PlusMenuSection | null => (s.kind === 'plusMenu' ? s.section : null)
/** The page the palette opens on; one stable empty list while it is closed or at its root. */
export const palettePageOf = (s: Overlay): string[] => (s.kind === 'palette' ? s.page : ROOT_PAGE)
export const paletteKeyOf = (s: Overlay): number => (s.kind === 'palette' ? s.key : 0)
export const quickOpenQueryOf = (s: Overlay): string => (s.kind === 'quickOpen' ? s.query : '')

/**
 * Opening one of these closes Settings: they all draw over it. The "+" menu
 * is the composer's own popover and leaves Settings as it is.
 */
export const coversSettings = (s: Overlay): boolean => s.kind !== 'none' && s.kind !== 'plusMenu'
