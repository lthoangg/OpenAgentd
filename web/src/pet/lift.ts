/**
 * A fall or a throw under way. `ms` and `ease` are how the pet's move to
 * its new place goes in a fall (CSS does the moving: one transition on the
 * pet, no per-frame work in the page); a throw's flight (`fly`) is one Web
 * Animation along its path, with no transition.
 */
export type Lift = { ms: number; ease: string; phase: 'fall' | 'fly' | 'land' }

/** The pose of a fall or a throw: it sits after the landing. */
export function liftPose(lift: Lift | null): 'sit' | 'fall' | null {
  if (!lift) return null
  return lift.phase === 'land' ? 'sit' : 'fall'
}

/** The steps of a jump: look toward the target, crouch, leap along an arc, land. */
export type JumpPhase = 'look' | 'crouch' | 'leap' | 'land'
