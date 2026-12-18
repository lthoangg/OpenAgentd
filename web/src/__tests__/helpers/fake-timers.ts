/**
 * Hand-driven timers: `setTimeout` or `setInterval` queue their callbacks,
 * and `tick(ms)` moves a fake clock forward and runs what came due. Call
 * `restore()` when the test ends. (Bun has no jest-style fake timers.)
 */

/**
 * Replaces `setTimeout`/`clearTimeout`, starting the clock at `now`. With
 * `clock` (the default) `Date.now` reads the fake clock too.
 */
export function fakeTimeouts({ now = 0, clock = true }: { now?: number; clock?: boolean } = {}) {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const realDateNow = Date.now
  let sequence = 0
  const timers = new Map<number, { callback: () => void; due: number }>()

  globalThis.setTimeout = ((callback: TimerHandler, delay?: number) => {
    const id = ++sequence
    timers.set(id, { callback: callback as () => void, due: now + (delay ?? 0) })
    return id as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: number) => { timers.delete(id) }) as typeof clearTimeout
  if (clock) Date.now = () => now

  return {
    tick(ms: number) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now) {
          timers.delete(id)
          timer.callback()
        }
      }
    },
    restore() {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
      if (clock) Date.now = realDateNow
    },
  }
}

/** Replaces `setInterval`/`clearInterval` and `Date.now`, starting the clock at 0. */
export function fakeIntervals() {
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  const realDateNow = Date.now
  let now = 0
  let sequence = 0
  const timers = new Map<number, { callback: () => void; interval: number; due: number }>()

  globalThis.setInterval = ((callback: TimerHandler, delay?: number) => {
    const id = ++sequence
    timers.set(id, { callback: callback as () => void, interval: delay ?? 0, due: now + (delay ?? 0) })
    return id as unknown as ReturnType<typeof setInterval>
  }) as unknown as typeof setInterval
  globalThis.clearInterval = ((id: number) => { timers.delete(id) }) as typeof clearInterval
  Date.now = () => now

  return {
    /** The delay of every live interval. */
    intervals() {
      return [...timers.values()].map((timer) => timer.interval)
    },
    tick(ms: number) {
      now += ms
      for (const [id, timer] of [...timers]) {
        if (timer.due <= now) {
          timer.due += timer.interval
          timer.callback()
          if (!timers.has(id)) continue
        }
      }
    },
    restore() {
      globalThis.setInterval = realSetInterval
      globalThis.clearInterval = realClearInterval
      Date.now = realDateNow
    },
  }
}
