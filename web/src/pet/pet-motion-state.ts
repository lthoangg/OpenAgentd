import { defineMachine } from '@/utils/machine'

import type { JumpPhase, Lift } from './lift'

/**
 * What the pet's body is doing (``Pet``, ``useMoves``).
 *
 * - ``sit``: resting between walks; the sit pause runs, then it walks on or
 *   jumps (``chooseLift``).
 * - ``roam``: up and about; it walks while nothing else holds it.
 * - ``drag``: held by the pointer.
 * - ``dropped``: let go in mid-air; its fall or flight starts once the
 *   window has room for it. A shell that re-places it now makes it fall
 *   where it is put.
 * - ``jump``: onto a window or back down, in ``phase``s (look, crouch,
 *   leap, land); ``down`` leans it forward instead of up.
 * - ``lift``: a fall or a throw (``Lift``: fall, fly, then land).
 *   ``dropped`` is true for one that began with a drop, so a re-place
 *   mid-flight falls again.
 *
 * Zoomies (pet-zoom-state), a reaction, a bubble and the right-click menu
 * sit over this: they change the pose, not what the body is doing.
 *
 * A request to sit or get up while something holds the pet (a drag, a drop,
 * a jump, a fall) changes nothing: what holds it decides what comes next.
 * The jump's and the fall's timers, Web Animations and requests for window
 * room are run by ``useMoves`` after each move and cleared by the next one.
 */
export type PetMotion =
  | { kind: 'sit' }
  | { kind: 'roam' }
  | { kind: 'drag' }
  | { kind: 'dropped' }
  | { kind: 'jump'; phase: JumpPhase; down: boolean }
  | { kind: 'lift'; lift: Lift; dropped: boolean }

export type PetMotionEvent =
  /** It sits: a walk reached its end, the panting is over, the menu closed. */
  | { type: 'settle' }
  /** It gets up: a sit ended with a walk, zoomies started, or a jump it waited for no longer applies. */
  | { type: 'wander' }
  /** The pointer moved it past the drag slop. */
  | { type: 'grab' }
  /** Let go: in mid-air it falls or flies once there is room (``falls``), else it stands there. */
  | { type: 'drop'; falls: boolean }
  /** A jump starts with a look toward where it goes. */
  | { type: 'jump'; down: boolean }
  /** The jump's next phase: look → crouch → leap → land, then it walks on. */
  | { type: 'step' }
  /** A jump stops where it is drawn: a fall or a throw takes over, or the window it aimed for is gone. */
  | { type: 'cut' }
  /** A fall starts (``ms`` and ``ease`` are its CSS transition). */
  | { type: 'fall'; ms: number; ease: string }
  /** A throw's flight starts. */
  | { type: 'fly' }
  /** The fall or the flight touched down: the squash. */
  | { type: 'touchdown' }
  /** Down and done: it sits a while. */
  | { type: 'landed' }
  /** The shell placed it somewhere new (a settings change, another display). */
  | { type: 'placed' }

export const PET_SITTING: PetMotion = { kind: 'sit' }

const LINEAR = 'var(--ease-linear)'

/** Something holds it; a request to sit or get up waits for that to end. */
const unchanged = (s: PetMotion): PetMotion => s

export const petMotionMachine = defineMachine<PetMotion, PetMotionEvent>('pet motion', {
  sit: {
    settle: unchanged,
    wander: () => ({ kind: 'roam' }),
    grab: () => ({ kind: 'drag' }),
    jump: (_, e) => ({ kind: 'jump', phase: 'look', down: e.down }),
    fall: (_, e) => ({ kind: 'lift', lift: { phase: 'fall', ms: e.ms, ease: e.ease }, dropped: false }),
    // Its window went away with motion turned down: it is just on the ground.
    landed: unchanged,
    placed: unchanged,
  },
  roam: {
    settle: () => PET_SITTING,
    wander: unchanged,
    grab: () => ({ kind: 'drag' }),
    jump: (_, e) => ({ kind: 'jump', phase: 'look', down: e.down }),
    fall: (_, e) => ({ kind: 'lift', lift: { phase: 'fall', ms: e.ms, ease: e.ease }, dropped: false }),
    landed: () => PET_SITTING,
    placed: unchanged,
  },
  drag: {
    settle: unchanged,
    wander: unchanged,
    drop: (_, e) => (e.falls ? { kind: 'dropped' } : PET_SITTING),
    placed: unchanged,
  },
  dropped: {
    settle: unchanged,
    wander: unchanged,
    grab: () => ({ kind: 'drag' }),
    fall: (_, e) => ({ kind: 'lift', lift: { phase: 'fall', ms: e.ms, ease: e.ease }, dropped: true }),
    fly: () => ({ kind: 'lift', lift: { phase: 'fly', ms: 0, ease: LINEAR }, dropped: true }),
    // Motion turned down or told to stay put: it is just there.
    landed: () => PET_SITTING,
    placed: unchanged,
  },
  jump: {
    settle: unchanged,
    wander: unchanged,
    grab: () => ({ kind: 'drag' }),
    step: (s) => {
      if (s.phase === 'look') return { ...s, phase: 'crouch' }
      if (s.phase === 'crouch') return { ...s, phase: 'leap' }
      if (s.phase === 'leap') return { ...s, phase: 'land' }
      return { kind: 'roam' }
    },
    cut: () => PET_SITTING,
    // Re-placed mid-jump: it stands where it is put, as it sat before the jump.
    placed: () => PET_SITTING,
  },
  lift: {
    settle: unchanged,
    wander: unchanged,
    grab: () => ({ kind: 'drag' }),
    // It falls again from where it is drawn: motion was turned down, or the window a throw aimed for is gone.
    fall: (s, e) => ({ kind: 'lift', lift: { phase: 'fall', ms: e.ms, ease: e.ease }, dropped: s.dropped }),
    touchdown: (s) => ({ ...s, lift: { phase: 'land', ms: 0, ease: LINEAR } }),
    landed: () => PET_SITTING,
    // A drop falls again where the shell put it; any other fall is cut short and it walks on.
    placed: (s) => (s.dropped ? { kind: 'dropped' } : { kind: 'roam' }),
  },
})

/** Resting between walks: the sit pause runs. */
export const isSitting = (s: PetMotion): boolean => s.kind === 'sit'

export const isDragged = (s: PetMotion): boolean => s.kind === 'drag'

export const isJumping = (s: PetMotion): boolean => s.kind === 'jump'

/** The fall or throw under way, if any. */
export const liftOf = (s: PetMotion): Lift | null => (s.kind === 'lift' ? s.lift : null)

/** Where a jump is, if one is under way. */
export const jumpPhaseOf = (s: PetMotion): JumpPhase | null => (s.kind === 'jump' ? s.phase : null)

/** A jump that goes down (it leans forward rather than looking up). */
export const jumpsDown = (s: PetMotion): boolean => s.kind === 'jump' && s.down

/** Mid-move, drawn somewhere the page's position does not say: a grab holds it where it is drawn. */
export const inMidMove = (s: PetMotion): boolean => s.kind === 'jump' || s.kind === 'lift'

/** Its body is busy with something other than sitting or walking: it stands still for the rest. */
export const motionHolds = (s: PetMotion): boolean => s.kind !== 'sit' && s.kind !== 'roam'

/** A re-place now makes it fall where it is put (it was dropped in mid-air). */
export const fallsWhenPlaced = (s: PetMotion): boolean => s.kind === 'dropped'
