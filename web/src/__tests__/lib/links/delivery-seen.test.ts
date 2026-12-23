/**
 * Routed deep-link delivery ids run once per page, across reloads: the
 * shell repeats each delivery for up to 20 s, and a reload inside that
 * window (a backend switch) would otherwise run the link again.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { deliveryTracker } from '@/lib/links/delivery-seen'

const KEY = 'test.delivery-seen'

afterEach(() => {
  window.sessionStorage.clear()
})

describe('delivery seen ids', () => {
  it('runs an id once and drops its repeats', () => {
    const tracker = deliveryTracker(KEY)
    expect(tracker('run-1')).toBe(true)
    expect(tracker('run-1')).toBe(false)
    expect(tracker('run-2')).toBe(true)
  })

  it('remembers ids across a reload: a later tracker with the same key skips them', () => {
    const before = deliveryTracker(KEY)
    expect(before('run-9')).toBe(true)
    // A page reload: a fresh tracker reads the same sessionStorage.
    const after = deliveryTracker(KEY)
    expect(after('run-9')).toBe(false)
    expect(after('run-10')).toBe(true)
  })

  it('keeps working, in memory only, when storage is blocked', () => {
    const original = window.sessionStorage.setItem
    window.sessionStorage.setItem = (() => { throw new Error('storage blocked') }) as typeof window.sessionStorage.setItem
    try {
      const tracker = deliveryTracker(KEY)
      expect(tracker('run-1')).toBe(true)
      expect(tracker('run-1')).toBe(false)
    } finally {
      window.sessionStorage.setItem = original
    }
  })

  it('forgets the oldest ids past the limit', () => {
    const tracker = deliveryTracker(KEY)
    for (let i = 0; i < 65; i++) expect(tracker(`run-${i}`)).toBe(true)
    // The oldest fell out of memory and of storage; the newest is remembered.
    const reloaded = deliveryTracker(KEY)
    expect(reloaded('run-0')).toBe(true)
    expect(reloaded('run-64')).toBe(false)
  })
})
