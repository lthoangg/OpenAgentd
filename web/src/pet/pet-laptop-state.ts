import { defineMachine } from '@/utils/machine'

/**
 * The pet's laptop while an agent runs (``Pet``): folded away before a walk,
 * carried on its back, and opened again when it stops to work.
 *
 * - ``rest``: no fold under way; open at its desk while it works.
 * - ``folding``: folded away at the end of a sit (``FOLD_MS``), then it walks.
 * - ``carried``: riding folded on its back while it walks or jumps.
 * - ``unfolding``: set down and opened (``FOLD_MS``) once it stops to work.
 *
 * ``carried`` follows the pose: the pet moves it in render when whether it
 * carries the laptop changes, so the opening starts on the frame the walk
 * ends. The fold's and the unfold's timers are effects keyed to the state.
 */
export type PetLaptop =
  | { kind: 'rest' }
  | { kind: 'folding' }
  | { kind: 'carried' }
  | { kind: 'unfolding' }

export type PetLaptopEvent =
  /** A sit while an agent runs is over: fold the laptop before the walk. */
  | { type: 'fold' }
  /** The fold is done. */
  | { type: 'folded' }
  /** The sit ended another way (grabbed, a new pause): no fold under way. */
  | { type: 'stopFold' }
  /** It walks or jumps with an agent running: the laptop rides on its back. */
  | { type: 'carry' }
  /** It stopped carrying: opened again if it stops to work, else just put away. */
  | { type: 'putDown'; unfold: boolean }
  /** The opening is done. */
  | { type: 'unfolded' }

export const LAPTOP_AT_REST: PetLaptop = { kind: 'rest' }

/** A sit that ends with nothing folding leaves the laptop as it is. */
const unchanged = (s: PetLaptop): PetLaptop => s

export const petLaptopMachine = defineMachine<PetLaptop, PetLaptopEvent>('pet laptop', {
  rest: {
    fold: () => ({ kind: 'folding' }),
    stopFold: unchanged,
    carry: () => ({ kind: 'carried' }),
  },
  folding: {
    folded: () => LAPTOP_AT_REST,
    stopFold: () => LAPTOP_AT_REST,
  },
  carried: {
    putDown: (_, e) => (e.unfold ? { kind: 'unfolding' } : LAPTOP_AT_REST),
    stopFold: unchanged,
  },
  unfolding: {
    unfolded: () => LAPTOP_AT_REST,
    // Off again before it was open.
    carry: () => ({ kind: 'carried' }),
    stopFold: unchanged,
  },
})

export const petLaptopStep = (s: PetLaptop, e: PetLaptopEvent): PetLaptop => petLaptopMachine.transition(s, e)

export const isCarried = (s: PetLaptop): boolean => s.kind === 'carried'

/** The fold or unfold the laptop is drawn in, if any. */
export const laptopFoldOf = (s: PetLaptop): 'folding' | 'unfolding' | null =>
  s.kind === 'folding' || s.kind === 'unfolding' ? s.kind : null
