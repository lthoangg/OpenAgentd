/**
 * Hold, then drag: the held finger steers the cursor (``use-terminal-touch.ts``),
 * as Termius does. Its travel turns into arrow keys: one per cell sideways,
 * so the cursor keeps up with the finger along a command, and one per two
 * rows up or down, so shell history does not race by. The axis is the one
 * the finger first moved along and holds until it lifts, so a sideways drag
 * that wobbles never recalls a history line.
 */

export type SteerAxis = 'x' | 'y'
export type SteerDirection = 'left' | 'right' | 'up' | 'down'

/** Rows of vertical travel per ↑ or ↓. */
const ROWS_PER_VERTICAL_STEP = 2

/** The axis of a first move ``dx``, ``dy``; a tie reads as sideways. */
export function steerAxis(dx: number, dy: number): SteerAxis {
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
}

/** Whole steps for a travel of ``dx``, ``dy`` from the hold, signed (left/up negative). */
export function steerSteps(axis: SteerAxis, dx: number, dy: number, cell: { width: number; height: number }): number {
  return axis === 'x' ? Math.trunc(dx / cell.width) : Math.trunc(dy / (cell.height * ROWS_PER_VERTICAL_STEP))
}

export function steerDirection(axis: SteerAxis, step: number): SteerDirection {
  if (axis === 'x') return step < 0 ? 'left' : 'right'
  return step < 0 ? 'up' : 'down'
}

const FINALS: Record<SteerDirection, string> = { up: 'A', down: 'B', right: 'C', left: 'D' }

/** The arrow's bytes: ``ESC O x`` when the program asked for application cursor keys (vim, less), ``ESC [ x`` otherwise. */
export function arrowKey(direction: SteerDirection, applicationCursor: boolean): string {
  return `\x1b${applicationCursor ? 'O' : '['}${FINALS[direction]}`
}
