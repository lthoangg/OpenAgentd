/**
 * Deterministic ``setTimeout`` for tests that step through a motion's
 * timed unmount. Unlike Bun's ``jest.useFakeTimers`` (which also fakes
 * intervals and ``Date``), only ``setTimeout`` is stepped. Under the parallel
 * run, real timers can lag by seconds; stepping them keeps exit-motion tests
 * exact. Wrap ``tick`` in ``act`` when the callbacks update React state.
 */
export function useFakeTimers() {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  let now = 0
  let sequence = 0
  const timers = new Map<number, { callback: () => void; due: number }>()
  globalThis.setTimeout = ((callback: TimerHandler, delay?: number) => {
    const id = ++sequence
    timers.set(id, { callback: callback as () => void, due: now + (delay ?? 0) })
    return id as unknown as ReturnType<typeof setTimeout>
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: number) => {
    timers.delete(id)
  }) as typeof clearTimeout
  return {
    /** The fake clock, in ms since it started; stub ``performance.now`` with it when the code reads the time too. */
    now: () => now,
    /** Advance the clock, running every timer that falls due (and any they schedule). */
    tick(ms: number) {
      const until = now + ms
      for (;;) {
        const next = [...timers].filter(([, t]) => t.due <= until).sort((a, b) => a[1].due - b[1].due)[0]
        if (!next) break
        timers.delete(next[0])
        now = Math.max(now, next[1].due)
        next[1].callback()
      }
      now = until
    },
    restore() {
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
    },
  }
}

/**
 * Real timers a test can run early. For a component's grace period (the
 * second or more it waits before it decides something) or its poll, where
 * the test wants what happens after the wait and not the wait itself:
 * ``skip(3000)`` runs, in due order, every held timer that falls due in the
 * next 3 s, and any they schedule within it (an interval's next rounds too).
 *
 * Unlike ``useFakeTimers``, a timer nobody skips still fires on time, so
 * ``waitFor`` keeps its own timeout and a failing test fails with its
 * message, as long as that timeout is shorter than ``atLeast``. Only timers
 * and intervals of ``atLeast`` ms or longer are held; shorter ones are left
 * alone. Wrap ``skip`` in ``act`` when the callbacks update React state.
 */
export function useSkippableTimers({ atLeast }: { atLeast: number }) {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  // How far skips have moved the test's clock ahead of the real one.
  let ahead = 0
  const now = () => performance.now() + ahead
  type Held = { callback: () => void; due: number; real: ReturnType<typeof realSetTimeout> }
  const held = new Map<object, Held>()
  const hold = (run: () => void, delay: number) => {
    const real = realSetTimeout(() => {
      held.delete(real as object)
      run()
    }, delay)
    held.set(real as object, { callback: run, due: now() + delay, real })
    return real
  }
  globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
    const run = () => (callback as (...a: unknown[]) => void)(...args)
    if ((delay ?? 0) < atLeast) return realSetTimeout(run, delay)
    return hold(run, delay ?? 0)
  }) as unknown as typeof setTimeout
  globalThis.clearTimeout = ((id: ReturnType<typeof realSetTimeout>) => {
    held.delete(id as object)
    realClearTimeout(id)
  }) as typeof clearTimeout
  // A held interval is a held timer that arms the next one before each round.
  const intervals = new Map<object, { current: ReturnType<typeof realSetTimeout> }>()
  globalThis.setInterval = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
    const run = () => (callback as (...a: unknown[]) => void)(...args)
    if ((delay ?? 0) < atLeast) return realSetInterval(run, delay)
    const id = {}
    const round = () => {
      interval.current = hold(round, delay ?? 0)
      run()
    }
    const interval = { current: hold(round, delay ?? 0) }
    intervals.set(id, interval)
    return id
  }) as unknown as typeof setInterval
  const stopInterval = (id: object) => {
    const interval = intervals.get(id)
    if (!interval) return false
    intervals.delete(id)
    held.delete(interval.current as object)
    realClearTimeout(interval.current)
    return true
  }
  globalThis.clearInterval = ((id: ReturnType<typeof realSetInterval>) => {
    if (!stopInterval(id as object)) realClearInterval(id)
  }) as typeof clearInterval
  return {
    /** Run now every held timer due within `ms`, earliest first. */
    skip(ms: number) {
      const until = now() + ms
      for (;;) {
        const next = [...held].filter(([, t]) => t.due <= until).sort((a, b) => a[1].due - b[1].due)[0]
        if (!next) break
        held.delete(next[0])
        realClearTimeout(next[1].real)
        // A timer the callback schedules counts from this one's due time.
        ahead = Math.max(ahead, next[1].due - performance.now())
        next[1].callback()
      }
      ahead = Math.max(ahead, until - performance.now())
    },
    restore() {
      for (const id of [...intervals.keys()]) stopInterval(id)
      for (const timer of held.values()) realClearTimeout(timer.real)
      held.clear()
      globalThis.setTimeout = realSetTimeout
      globalThis.clearTimeout = realClearTimeout
      globalThis.setInterval = realSetInterval
      globalThis.clearInterval = realClearInterval
    },
  }
}
