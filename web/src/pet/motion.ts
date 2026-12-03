/**
 * How the pet moves: walking and zoomies, jumps onto other windows, falls,
 * throws, and where it may stand. Pure decisions; Pet.tsx does the moving.
 */
import type { Box, PetMovement, PetSettings } from './state'

// ── Size and motion ────────────────────────────────────────────────────────

/** Room kept above the pet for its marks (the alert, the badge, the z z). */
export const TOP_ROOM = 28

/** Walking speed in CSS px per second; 0 stays put. */
export const WALK_SPEED: Record<PetMovement, number> = { still: 0, calm: 28, playful: 72, chaotic: 90 }

/** How long it sits between walks, in ms: [min, max]. */
export const SIT_PAUSE: Record<PetMovement, [number, number]> = {
  still: [Infinity, Infinity],
  calm: [4000, 10000],
  playful: [1000, 3500],
  chaotic: [600, 2000],
}

/** While an agent runs it sits at its laptop at least this long between walks. */
const BUSY_SIT_MIN = 6000

/**
 * How long it sits between walks, in ms: [min, max]. While an agent runs it
 * mostly works, so the pause is twice as long and never short.
 */
export function sitPause(movement: PetMovement, busy: boolean): [number, number] {
  const [min, max] = SIT_PAUSE[movement]
  if (!busy) return [min, max]
  const busyMin = Math.max(min * 2, BUSY_SIT_MIN)
  return [busyMin, Math.max(max * 2, busyMin + 4000)]
}

// ── Zoomies ────────────────────────────────────────────────────────────────

/** Running speed, in CSS px per second. */
export const ZOOM_SPEED = 320
/** Dashes in one bout. */
export const ZOOM_DASHES = 4
/** How long it pants after a bout. */
export const PANT_MS = 2500
/** How long between bouts on its own, when chaotic: [min, max] in ms. */
const ZOOM_EVERY: [number, number] = [60_000, 120_000]

/**
 * Ms until the next bout on its own, or null when it never runs about
 * unasked (not chaotic, or an agent is running: zoomies are for idle time).
 */
export function zoomDelay(movement: PetMovement, random: number, busy = false): number | null {
  if (movement !== 'chaotic' || busy) return null
  const [min, max] = ZOOM_EVERY
  return min + random * (max - min)
}

/** Whether a finished turn sets it running about. */
export function zoomsWhenDone(movement: PetMovement): boolean {
  return movement === 'playful' || movement === 'chaotic'
}

// ── The pointer ────────────────────────────────────────────────────────────

/** How long the pointer rests beside the pet before it pounces. */
export const POUNCE_AFTER_MS = 1200

/** The pointer rests close beside the pet (not on it): close enough to pounce. */
export function withinPounce(pet: Box, pointer: { x: number; y: number }): boolean {
  const gap = pointer.x < pet.x ? pet.x - pointer.x : pointer.x - (pet.x + pet.width)
  return gap >= 12 && gap <= 160 && pointer.y >= pet.y - 60 && pointer.y <= pet.y + pet.height + 30
}

// ── Climbing on windows ────────────────────────────────────────────────────

/** Another app's window, front first, in the page's CSS px (from the shell). */
export interface OtherWindow {
  id: number
  x: number
  y: number
  width: number
  height: number
}

/** A top edge the pet can stand and walk on; `y` is where its feet go. */
export interface Ledge {
  id: number
  x: number
  y: number
  width: number
}

/** Where the pet stands: which window, and that window's left edge then. */
export interface Perch {
  id: number
  ledgeX: number
}

/** Room kept between the pet and anything above it. */
const HEADROOM = 8
/** The leap itself: it takes longer the farther it goes, never a flash and never a float. */
export const JUMP_MIN_MS = 450
export const JUMP_MAX_MS = 750
/** Points sampled along the leap's arc (the browser draws straight lines between them). */
export const JUMP_STEPS = 12
/** In pet heights: how far above the higher of the two stances a jump up clears... */
export const JUMP_CLEAR = 0.6
/** ...and how high the small hop is that a jump down starts with. */
export const JUMP_HOP = 0.35
/** After a sit, the chance it jumps onto a window (when it may climb). */
export const CLIMB_CHANCE = 0.35
/** After a sit on a window, the chance it jumps back down. */
export const JUMP_DOWN_CHANCE = 0.25

/**
 * The top edges the pet can stand on: each window's edge with room above
 * it (not under the top of the screen, not down on the ground), minus what
 * windows in front cover, keeping the widest piece long enough to walk on.
 */
export function ledges(windows: OtherWindow[], area: { width: number; height: number }, pet: { width: number; height: number }): Ledge[] {
  const found: Ledge[] = []
  windows.forEach((w, i) => {
    if (w.y < pet.height + HEADROOM || w.y > area.height - pet.height - HEADROOM) return
    let pieces: Array<[number, number]> = [[Math.max(0, w.x), Math.min(area.width, w.x + w.width)]]
    for (const front of windows.slice(0, i)) {
      // In front and over the space the pet would stand in.
      if (front.y >= w.y + 2 || front.y + front.height <= w.y - pet.height - HEADROOM) continue
      const [lo, hi] = [front.x, front.x + front.width]
      pieces = pieces.flatMap(([a, b]): Array<[number, number]> => {
        if (hi <= a || lo >= b) return [[a, b]]
        return [[a, Math.min(b, lo)], [Math.max(a, hi), b]].filter(([p, q]) => q > p) as Array<[number, number]>
      })
    }
    const widest = pieces.reduce<[number, number] | null>((best, p) => (!best || p[1] - p[0] > best[1] - best[0] ? p : best), null)
    if (widest && widest[1] - widest[0] >= pet.width * 1.5) found.push({ id: w.id, x: widest[0], y: w.y, width: widest[1] - widest[0] })
  })
  return found
}

/**
 * Where a perched pet at `x` goes when the windows change: along with its
 * window, kept on the edge; null when the edge is gone and it falls.
 */
export function followLedge(perch: Perch, x: number, all: Ledge[], pet: { width: number; height: number }): { x: number; y: number; perch: Perch } | null {
  const ledge = all.find((l) => l.id === perch.id)
  if (!ledge) return null
  const moved = x + (ledge.x - perch.ledgeX)
  return {
    x: Math.min(Math.max(moved, ledge.x), ledge.x + ledge.width - pet.width),
    y: ledge.y - pet.height,
    perch: { id: ledge.id, ledgeX: ledge.x },
  }
}

/** Where one dash of the zoomies ends: near the far side of the screen. */
export function dashTarget(x: number, width: number, petWidth: number, random: number): number {
  const room = Math.max(0, width - petWidth)
  const reach = room * (0.05 + random * 0.2)
  return x + petWidth / 2 < width / 2 ? room - reach : reach
}

// ── Falls ────────────────────────────────────────────────────────

/** Falling: gravity and the fastest it gets, in CSS px per second (squared). */
export const GRAVITY = 3000
export const FALL_MAX_SPEED = 1100


/** What it can do to change height: stay, or jump (to a window's edge, or `null` for the ground). */
export type LiftChoice =
  | { type: 'stay' }
  | { type: 'jump'; ledge: Ledge | null }

export interface LiftContext {
  movement: PetMovement
  /** May use other windows (the setting). Without it only the ground is a place to stand. */
  climb: boolean
  reducedMotion: boolean
  /** Dragged, its menu open, a bubble up, a question waiting, or already mid-move. */
  held: boolean
  /** Standing on a window's edge. */
  perched: boolean
  /** The pet's left edge and top. */
  x: number
  y: number
  ledges: Ledge[]
  pet: { width: number; height: number }
  area: { width: number; height: number }
}

/** Whether it may start any change of height now. */
export function liftsAllowed(ctx: Pick<LiftContext, 'movement' | 'reducedMotion' | 'held'>): boolean {
  return ctx.movement !== 'still' && !ctx.reducedMotion && !ctx.held
}

/** Whether a drop in mid-air falls to the nearest surface (else it stays where dropped). */
export function dropFalls(ctx: { movement: PetMovement; climb: boolean; reducedMotion: boolean }): boolean {
  return ctx.climb && ctx.movement !== 'still' && !ctx.reducedMotion
}

/**
 * How it changes height after a sit: nothing, or a jump, whatever the
 * height. One roll picks: the nearest window above (CLIMB_CHANCE), or the
 * way down from the one it stands on (JUMP_DOWN_CHANCE). Calm and stay-put
 * pets never climb windows. Reduced motion, stay-put and a held pet never
 * jump.
 */
export function chooseLift(ctx: LiftContext, random: () => number): LiftChoice {
  if (!liftsAllowed(ctx)) return { type: 'stay' }
  const roll = random()
  const playful = ctx.movement === 'playful' || ctx.movement === 'chaotic'
  const mayClimb = ctx.climb && playful
  if (mayClimb && ctx.perched) {
    if (roll < JUMP_DOWN_CHANCE) return { type: 'jump', ledge: null }
  } else if (mayClimb) {
    const above = ctx.ledges.filter((l) => l.y - ctx.pet.height < ctx.y - 4)
    if (above.length > 0) {
      const gap = (l: { x: number; width: number }) => Math.abs(l.x + l.width / 2 - ctx.x)
      const ledge = above.reduce((best, l) => (gap(l) < gap(best) ? l : best))
      if (roll < CLIMB_CHANCE) return { type: 'jump', ledge }
    }
  }
  return { type: 'stay' }
}

/** How long a leap over `distance` px takes: a little longer the farther it goes. */
export function jumpMs(distance: number): number {
  return Math.min(JUMP_MAX_MS, Math.max(JUMP_MIN_MS, Math.round(JUMP_MIN_MS + Math.abs(distance) * 0.4)))
}

/**
 * The top the pet reaches at the highest point of a jump. Up onto a window
 * it clears the higher of the two stances by JUMP_CLEAR pet heights; down it
 * first hops JUMP_HOP pet heights above where it stands. Never above the
 * top of the screen.
 */
export function jumpApexY(from: { y: number }, to: { y: number }, pet: { height: number }): number {
  const lower = Math.min(from.y, to.y)
  const apex = to.y > from.y ? from.y - pet.height * JUMP_HOP : lower - pet.height * JUMP_CLEAR
  return Math.min(Math.max(apex, 0), lower)
}

/**
 * Where the pet's top-left is along a leap, `steps + 1` points from `from`
 * to `to`: x moves evenly, y follows a parabola that peaks at jumpApexY
 * (y grows downward, so the peak is the smallest y).
 */
export function jumpPath(from: { x: number; y: number }, to: { x: number; y: number }, pet: { height: number }, steps: number = JUMP_STEPS): Array<{ x: number; y: number }> {
  const apex = jumpApexY(from, to, pet)
  // y(t) = apex + a (t - peak)², through both ends: sqrt(a) is the sum of the two drops' roots.
  const rootUp = Math.sqrt(Math.max(0, from.y - apex))
  const rootDown = Math.sqrt(Math.max(0, to.y - apex))
  const root = rootUp + rootDown
  const a = root * root
  const peak = root > 0 ? rootUp / root : 0.5
  const count = Math.max(1, Math.round(steps))
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count
    return { x: from.x + (to.x - from.x) * t, y: i === 0 ? from.y : i === count ? to.y : apex + a * (t - peak) * (t - peak) }
  })
}

/** The box a jump from `from` to `to` covers, its whole arc included: what the window must hold. */
export function jumpReach(from: { x: number; y: number }, to: { x: number; y: number }, pet: { width: number; height: number }): Box {
  const top = jumpApexY(from, to, pet)
  const left = Math.min(from.x, to.x)
  return { x: left, y: top, width: Math.abs(to.x - from.x) + pet.width, height: Math.max(from.y, to.y) + pet.height - top }
}

/** The distance in which a fall reaches its top speed. */
const FALL_RAMP = (FALL_MAX_SPEED * FALL_MAX_SPEED) / (2 * GRAVITY)

/** How long a fall over `distance` px takes: gravity, then a capped speed. */
export function fallMs(distance: number): number {
  const d = Math.max(0, distance)
  const seconds = d <= FALL_RAMP ? Math.sqrt((2 * d) / GRAVITY) : FALL_MAX_SPEED / GRAVITY + (d - FALL_RAMP) / FALL_MAX_SPEED
  return Math.round(seconds * 1000)
}

/** Whether the fall is long enough to reach its top speed (it eases in, then keeps the speed). */
export function fallCapped(distance: number): boolean {
  return distance > FALL_RAMP
}

/**
 * Where a pet at `at` lands: on the nearest window edge below it that its
 * middle is over (moved onto the edge if it hangs over), else the ground,
 * whose top is `groundY`. A pet already on or below that stays where it is.
 */
export function fallTarget(
  at: { x: number; y: number },
  all: Ledge[],
  groundY: number,
  pet: { width: number; height: number },
): { x: number; y: number; ledge: Ledge | null } {
  const middle = at.x + pet.width / 2
  let best: { x: number; y: number; ledge: Ledge | null } = { x: at.x, y: Math.max(groundY, at.y), ledge: null }
  for (const l of all) {
    const top = l.y - pet.height
    if (middle < l.x || middle > l.x + l.width || top < at.y - 1 || top >= best.y) continue
    best = { x: Math.min(Math.max(at.x, l.x), l.x + l.width - pet.width), y: top, ledge: l }
  }
  return best
}

// ── Throws ─────────────────────────────────────────────────────────────────

/** A fling at least this fast (CSS px per second) when it is let go throws the pet; slower is a drop. */
export const THROW_MIN_SPEED = 400
/** The fastest a throw goes, and the fastest it falls while flying. */
export const THROW_MAX_SPEED = 2800
/** The fling's speed is read over this last stretch of the drag. */
export const THROW_SAMPLE_MS = 80
/** The pointer stood still this long before it let go: no throw. */
export const THROW_STALE_MS = 50
/** Samples closer together than this say nothing reliable about speed. */
export const THROW_MIN_SPAN_MS = 12
/** What is left of its speed after it bounces off the side or the top of the screen. */
export const WALL_BOUNCE = 0.5
/** The flight is worked out in steps this long (ms). */
const THROW_STEP_MS = 1000 / 120
/** However it bounces, a flight ends by then (it is down long before). */
const THROW_MAX_MS = 5000

/** Where the pointer was during a drag (area px) and when (ms). */
export interface PointerSample {
  x: number
  y: number
  t: number
}

/** A speed in CSS px per second; y grows downward. */
export interface Velocity {
  vx: number
  vy: number
}

/**
 * How fast the pointer was going when it let go at `releasedAt`: over the
 * last THROW_SAMPLE_MS of the drag, capped at THROW_MAX_SPEED. Nothing when
 * it stood still before letting go, or with too little to go on.
 */
export function throwVelocity(samples: PointerSample[], releasedAt: number): Velocity {
  const still = { vx: 0, vy: 0 }
  const last = samples.at(-1)
  if (!last || releasedAt - last.t > THROW_STALE_MS) return still
  const first = samples.find((s) => s.t >= last.t - THROW_SAMPLE_MS) ?? last
  const span = last.t - first.t
  if (span < THROW_MIN_SPAN_MS) return still
  const vx = ((last.x - first.x) / span) * 1000
  const vy = ((last.y - first.y) / span) * 1000
  const speed = Math.hypot(vx, vy)
  if (!Number.isFinite(speed)) return still
  const scale = speed > THROW_MAX_SPEED ? THROW_MAX_SPEED / speed : 1
  return { vx: vx * scale, vy: vy * scale }
}

/** Whether a release at this speed throws the pet (else it is a drop). */
export function isThrow(v: Velocity): boolean {
  return Math.hypot(v.vx, v.vy) >= THROW_MIN_SPEED
}

/** Whether it may be thrown at all: not when told to stay put, nor with reduced motion. */
export function throwsAllowed(ctx: { movement: PetMovement; reducedMotion: boolean }): boolean {
  return ctx.movement !== 'still' && !ctx.reducedMotion
}

export interface ThrowInput {
  /** The pet's top-left when it is let go. */
  from: { x: number; y: number }
  velocity: Velocity
  area: { width: number; height: number }
  pet: { width: number; height: number }
  /** Window edges it may land on (none with climbing off). */
  ledges: Ledge[]
  /** The pet's top when it stands on the ground. */
  groundY: number
}

export interface ThrowPath {
  /** The pet's top-left along the way, from `from` (t = 0) to where it lands (t = ms). */
  points: PointerSample[]
  ms: number
  land: { x: number; y: number; ledge: Ledge | null }
  /** The box the whole flight covers, the pet included: what the window must hold. */
  reach: Box
}

/**
 * The flight of a thrown pet: gravity pulls it down (falling no faster than
 * THROW_MAX_SPEED), it bounces off the sides of the screen and the room at
 * the top at WALL_BOUNCE of its speed, and it lands on the first window
 * edge it comes down onto with its middle over it, or else on the ground.
 * Going up it passes in front of windows.
 */
export function throwPath({ from, velocity, area, pet, ledges: all, groundY }: ThrowInput): ThrowPath {
  const maxX = Math.max(0, area.width - pet.width)
  const minY = Math.min(TOP_ROOM, groundY)
  const dt = THROW_STEP_MS / 1000
  let { x, y } = from
  let { vx, vy } = velocity
  let t = 0
  const points: PointerSample[] = [{ x, y, t: 0 }]
  let land: ThrowPath['land'] | null = null
  while (!land) {
    if (t >= THROW_MAX_MS) {
      land = { x, y: groundY, ledge: null }
      points.push({ x, y: groundY, t })
      break
    }
    vy = Math.min(vy + GRAVITY * dt, THROW_MAX_SPEED)
    let nx = x + vx * dt
    let ny = y + vy * dt
    if (nx < 0) {
      nx = Math.min(-nx, maxX)
      vx = -vx * WALL_BOUNCE
    } else if (nx > maxX) {
      nx = Math.max(2 * maxX - nx, 0)
      vx = -vx * WALL_BOUNCE
    }
    if (ny < minY) {
      ny = minY
      vy = -vy * WALL_BOUNCE
    }
    if (ny > y) {
      // Coming down: the first surface it crosses in this step, the ground at the latest.
      let hit: { top: number; ledge: Ledge | null } = ny >= groundY ? { top: groundY, ledge: null } : { top: Infinity, ledge: null }
      for (const l of all) {
        const top = l.y - pet.height
        if (top < y || top > ny || top >= hit.top) continue
        const f = (top - y) / (ny - y)
        const middle = x + (nx - x) * f + pet.width / 2
        if (middle >= l.x && middle <= l.x + l.width) hit = { top, ledge: l }
      }
      if (Number.isFinite(hit.top)) {
        const f = ny === y ? 1 : (hit.top - y) / (ny - y)
        const at = x + (nx - x) * f
        const landX = hit.ledge ? Math.min(Math.max(at, hit.ledge.x), hit.ledge.x + hit.ledge.width - pet.width) : at
        t += THROW_STEP_MS * f
        land = { x: landX, y: hit.top, ledge: hit.ledge }
        points.push({ x: landX, y: hit.top, t })
        break
      }
    }
    x = nx
    y = ny
    t += THROW_STEP_MS
    points.push({ x, y, t })
  }
  // Whole milliseconds for the timer; drop a point the rounding put at or past the end.
  const ms = Math.max(1, Math.round(t))
  const end = points.pop()!
  const path = points.filter((p) => p.t < ms)
  path.push({ x: end.x, y: end.y, t: ms })
  const xs = path.map((p) => p.x)
  const ys = path.map((p) => p.y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return {
    points: path,
    ms,
    land,
    reach: { x: left, y: top, width: Math.max(...xs) - left + pet.width, height: Math.max(...ys) - top + pet.height },
  }
}

// ── Placement ──────────────────────────────────────────────────────────────

/** Keep the pet inside the display, left to right. */
export function clampX(x: number, stripWidth: number, petWidth: number): number {
  const max = Math.max(0, stripWidth - petWidth)
  if (!Number.isFinite(x)) return 0
  return Math.min(Math.max(0, x), max)
}

/** The pet's starting x from a saved 0..1 position (default: a third of the way). */
export function startX(position: PetSettings['position'], stripWidth: number, petWidth: number): number {
  const fraction = position && Number.isFinite(position.x) ? position.x : 0.3
  return clampX(fraction * stripWidth, stripWidth, petWidth)
}

/** Keep the pet's top inside the display, with room above it for its marks. */
export function clampY(y: number, areaHeight: number, petHeight: number): number {
  const max = Math.max(0, areaHeight - petHeight)
  const min = Math.min(TOP_ROOM, max)
  if (!Number.isFinite(y)) return max
  return Math.min(Math.max(min, y), max)
}

/** The pet's starting top from a saved 0..1 feet height (default: the bottom edge). */
export function startY(position: PetSettings['position'], areaHeight: number, petHeight: number): number {
  const fraction = position && typeof position.y === 'number' && Number.isFinite(position.y) ? position.y : 1
  return clampY(fraction * areaHeight - petHeight, areaHeight, petHeight)
}

/** The next spot to walk to: somewhere else along the strip, at least `minStep` away. */
export function nextTarget(x: number, stripWidth: number, petWidth: number, random: number, minStep = 80): number {
  const max = Math.max(0, stripWidth - petWidth)
  if (max <= minStep) return clampX(x, stripWidth, petWidth)
  let target = random * max
  if (Math.abs(target - x) < minStep) target = x + (target >= x ? minStep : -minStep)
  if (target < 0 || target > max) target = x - (target - x)
  return clampX(target, stripWidth, petWidth)
}
