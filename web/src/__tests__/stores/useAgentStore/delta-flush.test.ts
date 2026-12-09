/**
 * When buffered stream deltas are applied: once per painted frame, less
 * often as a reply grows, and by a timer when the page gets no frames.
 */
import { describe, expect, it } from 'bun:test'
import { createDeltaFlush, type DeltaFlushClock } from '@/stores/useAgentStore/delta-flush'

/** A clock the test moves by hand: frames and timers fire only when asked. */
function handClock() {
  let now = 0
  let nextId = 1
  const frames = new Map<number, () => void>()
  const timers = new Map<number, { at: number; run: () => void }>()
  const clock: DeltaFlushClock = {
    now: () => now,
    frame: (run) => { const id = nextId++; frames.set(id, run); return id },
    cancelFrame: (id) => { frames.delete(id) },
    timeout: (run, ms) => { const id = nextId++; timers.set(id, { at: now + ms, run }); return id },
    clearTimeout: (id) => { timers.delete(id as number) },
  }
  return {
    clock,
    /** Paint a frame at ``ms`` from now: timers due by then fire first. */
    paint(ms = 16) {
      now += ms
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run() }
      const due = [...frames]
      frames.clear()
      for (const [, run] of due) run()
    },
    /** Time passes with no frames (a hidden page). */
    wait(ms: number) {
      now += ms
      for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.run() }
    },
  }
}

describe('delta flush', () => {
  it('applies the deltas of a short reply on the next frame, once', () => {
    const hand = handClock()
    let flushes = 0
    const flush = createDeltaFlush(() => { flushes += 1 }, hand.clock)
    flush.queued(10)
    flush.queued(10)
    flush.queued(10)
    expect(flushes).toBe(0)
    // Between frames nothing is applied: a store update no frame paints is wasted.
    hand.wait(20)
    expect(flushes).toBe(0)
    hand.paint(0)
    expect(flushes).toBe(1)
    hand.paint()
    expect(flushes).toBe(1)
  })

  it('applies the deltas of a long reply less often than every frame', () => {
    const hand = handClock()
    let flushes = 0
    const flush = createDeltaFlush(() => { flushes += 1 }, hand.clock)
    // A reply already 20k characters long, streaming 60 characters a frame for a second.
    flush.queued(20_000)
    hand.paint()
    flushes = 0
    for (let i = 0; i < 60; i++) {
      flush.queued(60)
      hand.paint()
    }
    expect(flushes).toBeLessThanOrEqual(16)
    expect(flushes).toBeGreaterThanOrEqual(10)
  })

  it('applies deltas by a timer when the page paints no frames', () => {
    const hand = handClock()
    let flushes = 0
    const flush = createDeltaFlush(() => { flushes += 1 }, hand.clock)
    flush.queued(10)
    hand.wait(200)
    expect(flushes).toBe(1)
  })

  it('applies at once when asked, and starts counting the reply again', () => {
    const hand = handClock()
    let flushes = 0
    const flush = createDeltaFlush(() => { flushes += 1 }, hand.clock)
    flush.queued(20_000)
    flush.now()
    expect(flushes).toBe(1)
    // Nothing left waiting for a frame.
    hand.paint()
    expect(flushes).toBe(1)
    // A new block after a structural frame: short again, so the next frame.
    flush.queued(10)
    hand.paint()
    expect(flushes).toBe(2)
  })
})
