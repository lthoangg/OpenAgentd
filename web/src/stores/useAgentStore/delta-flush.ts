/**
 * When a stream's buffered deltas (reply text, thinking, tool output) are
 * applied to the store. Each apply is one store update, and so one render
 * of the reply's markdown; an update between two painted frames is work
 * nobody sees. So they land on the next animation frame, at most once a
 * frame, and less often as the reply grows, since each render of a long
 * reply costs more: every frame up to ``SHORT_REPLY`` characters, then at
 * most every ``LONG_GAP_MS``, past ``LONGER_REPLY`` every ``LONGER_GAP_MS``.
 * A hidden page paints no frames, so a timer applies them there.
 *
 * ``now()`` applies at once: before every structural frame (a tool call,
 * ``done``), so the stream's order holds. It also starts the reply's count
 * again, as what follows is a new block.
 */

const SHORT_REPLY = 4_000
const LONGER_REPLY = 16_000
const LONG_GAP_MS = 33
const LONGER_GAP_MS = 66
/** A page that paints no frame this long after it was due is hidden. */
const NO_FRAME_MS = 100

/** The least time between two applies for a reply ``chars`` long. */
function gapFor(chars: number): number {
  if (chars < SHORT_REPLY) return 0
  return chars < LONGER_REPLY ? LONG_GAP_MS : LONGER_GAP_MS
}

export interface DeltaFlushClock {
  now: () => number
  frame: (run: () => void) => number
  cancelFrame: (id: number) => void
  timeout: (run: () => void, ms: number) => unknown
  clearTimeout: (handle: unknown) => void
}

const browserClock: DeltaFlushClock = {
  now: () => performance.now(),
  frame: (run) => requestAnimationFrame(run),
  cancelFrame: (id) => cancelAnimationFrame(id),
  timeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export interface DeltaFlush {
  /** Deltas of ``chars`` characters were buffered: apply them in good time. */
  queued: (chars: number) => void
  /** Apply what is buffered now. */
  now: () => void
}

export function createDeltaFlush(flush: () => void, clock: DeltaFlushClock = browserClock): DeltaFlush {
  let chars = 0
  let lastAt = Number.NEGATIVE_INFINITY
  let frame: number | null = null
  let waitTimer: unknown = null
  let fallback: unknown = null
  const cancel = () => {
    if (frame !== null) clock.cancelFrame(frame)
    if (waitTimer !== null) clock.clearTimeout(waitTimer)
    if (fallback !== null) clock.clearTimeout(fallback)
    frame = null
    waitTimer = null
    fallback = null
  }
  const run = () => {
    cancel()
    lastAt = clock.now()
    flush()
  }
  const pending = () => frame !== null || waitTimer !== null || fallback !== null
  return {
    queued(added) {
      chars += added
      if (pending()) return
      const wait = Math.max(0, lastAt + gapFor(chars) - clock.now())
      if (wait === 0) {
        frame = clock.frame(run)
      } else {
        waitTimer = clock.timeout(() => {
          waitTimer = null
          frame = clock.frame(run)
        }, wait)
      }
      fallback = clock.timeout(run, wait + NO_FRAME_MS)
    },
    now() {
      chars = 0
      run()
    },
  }
}
