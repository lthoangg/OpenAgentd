import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'
import { act, renderHook } from '@testing-library/react'

import { ProviderUsageError } from '@/lib/provider-usage'
import { useRetryCountdown } from '@/components/settings/pages/settings.models/ProfileUsage'

// The countdown ticks once a second on the clock; the tests step a fake one
// (Date.now and setInterval) instead of waiting out the seconds.
beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

describe('useRetryCountdown', () => {
  it('counts down on its own, from the state it keeps (not from the error alone)', () => {
    const error = new ProviderUsageError('rate_limited', { status: 429, retryAtMs: Date.now() + 5_000 })
    const { result } = renderHook(() => useRetryCountdown(error))
    const first = result.current
    expect(first).toBeGreaterThan(3_500)
    act(() => jest.advanceTimersByTime(1000))
    expect(result.current).toBeLessThan(first - 900)
    act(() => jest.advanceTimersByTime(1000))
    expect(result.current).toBeLessThan(first - 1900)
  })

  it('is zero for no error and for any error that is not a rate limit', () => {
    expect(renderHook(() => useRetryCountdown(null)).result.current).toBe(0)
    expect(renderHook(() => useRetryCountdown(new ProviderUsageError('unavailable'))).result.current).toBe(0)
  })

  it('stops at zero', () => {
    const error = new ProviderUsageError('rate_limited', { retryAtMs: Date.now() + 300 })
    const { result } = renderHook(() => useRetryCountdown(error))
    act(() => jest.advanceTimersByTime(1000))
    expect(result.current).toBe(0)
  })
})
