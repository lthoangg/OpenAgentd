import { defineMachine } from '@/utils/machine'

/**
 * The Review dock's show and hide, as its frame draws it (``useDockFrame``).
 *
 * - ``entering``: mounted by the show toggle on desktop; laid out one frame
 *   at 0 wide, so the width has a start to slide from.
 * - ``opening``: shown, the width sliding open (``PANEL_SLIDE_MS``).
 * - ``open``: shown and at rest: a drag or a window resize moves the edge at once.
 * - ``closing``: hidden, the width sliding shut (``PANEL_LEAVE_MS``); under
 *   reduced motion the panel fades at its open width instead.
 * - ``closed``: hidden and at rest, not parked yet.
 * - ``parked``: hidden and inert. Not at once, so the shell can still see
 *   focus inside it and give it back.
 *
 * ``show`` and ``hide`` follow the ``open`` prop and are moved in render, so
 * the width and its transition land in one commit. ``settled`` ends a
 * slide and ``park`` parks; the hook runs their timers, keyed to the state.
 */
export type DockFrame =
  | { kind: 'entering' }
  | { kind: 'opening' }
  | { kind: 'open' }
  | { kind: 'closing' }
  | { kind: 'closed' }
  | { kind: 'parked' }

export type DockFrameEvent =
  | { type: 'show' }
  | { type: 'hide' }
  | { type: 'laid_out' }
  | { type: 'settled' }
  | { type: 'park' }

/** The first state: a dock mounted open does not slide in, unless the toggle mounted it. */
export const dockFrameAt = ({ open, entering }: { open: boolean; entering: boolean }): DockFrame =>
  !open ? { kind: 'closed' } : entering ? { kind: 'entering' } : { kind: 'open' }

const opening = (): DockFrame => ({ kind: 'opening' })
const closing = (): DockFrame => ({ kind: 'closing' })
const parked = (): DockFrame => ({ kind: 'parked' })
/** A timer for a state the dock has left (its cleanup lost the race): nothing to do. */
const late = (s: DockFrame): DockFrame => s

export const dockFrameMachine = defineMachine<DockFrame, DockFrameEvent>('dock frame', {
  // Hidden again before its first frame: it never showed, so nothing slides.
  entering: { laid_out: opening, hide: () => ({ kind: 'closed' }) },
  opening: { settled: () => ({ kind: 'open' }), hide: closing, park: late },
  open: { hide: closing, settled: late, park: late },
  // Opening again meanwhile turns it back from where it is.
  closing: { settled: () => ({ kind: 'closed' }), park: parked, show: opening },
  closed: { park: parked, show: opening, settled: late },
  parked: { show: opening, settled: late, park: late },
})

export const dockFrameStep = (s: DockFrame, e: DockFrameEvent): DockFrame => dockFrameMachine.transition(s, e)

/** Shown as open: the width is the open one (``entering`` lays out at 0). */
export const dockShown = (s: DockFrame): boolean => s.kind === 'opening' || s.kind === 'open'

/** The open prop's side of the state: ``entering`` counts as open. */
export const dockOpenOf = (s: DockFrame): boolean => s.kind === 'entering' || dockShown(s)

/** The width is sliding open or shut. */
export const dockSliding = (s: DockFrame): boolean => s.kind === 'opening' || s.kind === 'closing'

export const dockParked = (s: DockFrame): boolean => s.kind === 'parked'
