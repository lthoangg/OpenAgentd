import { defineMachine } from '@/utils/machine'

/**
 * Where the pet's window stands against the frame the page asked for
 * (``useFrameFit``), for hiding the pet while the window's corner moves.
 *
 * - ``unplaced``: no shell has placed the window: the page asks for no
 *   frame, and a move goes at once.
 * - ``placed``: the window is where the shell last said. ``hiddenFor`` is
 *   the frame the pet was last hidden for, so a shell that never answers
 *   does not hide it again and again; a new frame from the shell clears it.
 * - ``shifting``: the page asked for a frame whose corner moves: the pet is
 *   hidden until the shell answers (or a short wait runs out).
 * - ``settling``: the shell answered; the pet shows once the webview has
 *   redrawn at the new size.
 *
 * The hook runs the timers: ``FRAME_WAIT_MS`` from ``shift``, and
 * ``FRAME_SETTLE_MS`` from each answer; both end with ``settled``.
 */
export type PetFrame =
  | { kind: 'unplaced' }
  | { kind: 'placed'; hiddenFor: string }
  | { kind: 'shifting'; hiddenFor: string }
  | { kind: 'settling' }

export type PetFrameEvent =
  /** The shell placed or moved the window. ``answers``: it is the frame asked for, or none was. */
  | { type: 'framed'; answers: boolean }
  /** The frame asked for moves the window's corner (``key`` names it). */
  | { type: 'shift'; key: string }
  | { type: 'settled' }

export const PET_UNPLACED: PetFrame = { kind: 'unplaced' }

const placed = (): PetFrame => ({ kind: 'placed', hiddenFor: '' })

export const petFrameMachine = defineMachine<PetFrame, PetFrameEvent>('pet frame', {
  unplaced: { framed: placed },
  placed: {
    framed: placed,
    // Hidden for this frame already: a shell that never answered it is not waited on twice.
    shift: (s, e) => (s.hiddenFor === e.key ? s : { kind: 'shifting', hiddenFor: e.key }),
  },
  shifting: {
    // An answer to an older request (or none of ours) keeps the wait.
    framed: (_s, e) => (e.answers ? { kind: 'settling' } : { kind: 'shifting', hiddenFor: '' }),
    // The shell never answered: show the pet where it is.
    settled: (s) => ({ kind: 'placed', hiddenFor: s.hiddenFor }),
  },
  settling: {
    // Each answer waits for its own redraw; the hook starts the settle again.
    framed: (s) => s,
    settled: placed,
  },
})

/** The pet is hidden while the window moves. */
export const petShifting = (s: PetFrame): boolean => s.kind === 'shifting' || s.kind === 'settling'

/** A shell places the window: the page asks for frames. */
export const petPlaced = (s: PetFrame): boolean => s.kind !== 'unplaced'
