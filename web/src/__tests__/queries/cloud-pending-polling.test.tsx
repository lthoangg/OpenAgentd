/**
 * How often a signer asks for pending requests to join. A desktop asks its
 * own server; a phone asks the cloud, where each ask counts against its
 * allowance, so only the screen where the person waits on a device asks
 * fast. A hidden page asks nothing.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'
import { focusManager } from '@tanstack/react-query'

import { createQueryClient, queryClient } from '@/lib/query-client'
import { queryWrapper } from '@/__tests__/helpers/rest/query'
import { useSkippableTimers } from '@/__tests__/fake-timers'

const realCloud = await import('@/api/cloud')
const realPhoneCloud = await import('@/api/phone-cloud')
let desktopReads = 0
let phoneReads = 0
mock.module('@/api/cloud', () => ({ ...realCloud, getCloudPending: async () => { desktopReads += 1; return [] } }))
mock.module('@/api/phone-cloud', () => ({
  ...realPhoneCloud,
  isPhoneCloudShell: () => true,
  getPhoneCloudPending: async () => { phoneReads += 1; return [] },
}))

const { useCloudPendingQuery, CLOUD_PENDING_POLL_MS } = await import('@/queries/cloud')
const { usePhoneCloudPending, PHONE_CLOUD_PENDING_POLL_MS, PHONE_CLOUD_PENDING_IDLE_POLL_MS } = await import('@/queries/phone-cloud')

/** The page is shown or hidden, as the browser reports it. */
function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
}

let timers: ReturnType<typeof useSkippableTimers>

beforeEach(() => {
  desktopReads = 0
  phoneReads = 0
  setVisibility('visible')
  timers = useSkippableTimers({ atLeast: 1000 })
})

afterEach(() => {
  timers.restore()
  cleanup()
  queryClient.clear()
  focusManager.setFocused(undefined)
})

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
const pass = (ms: number) => act(async () => { timers.skip(ms); await new Promise((resolve) => setTimeout(resolve, 0)) })

describe('the desktop asking for pending requests', () => {
  it('asks on its interval while shown, nothing while hidden, and at once when shown again', async () => {
    renderHook(() => useCloudPendingQuery(true), { wrapper: queryWrapper(createQueryClient()) })
    await settle()
    expect(desktopReads).toBe(1)
    await pass(CLOUD_PENDING_POLL_MS)
    expect(desktopReads).toBe(2)

    act(() => setVisibility('hidden'))
    await pass(CLOUD_PENDING_POLL_MS * 10)
    expect(desktopReads).toBe(2)

    act(() => setVisibility('visible'))
    await settle()
    expect(desktopReads).toBe(3)
  })
})

describe('the phone asking for pending requests', () => {
  it('asks fast where the person waits on a device and slowly elsewhere', async () => {
    renderHook(() => usePhoneCloudPending(true, true), { wrapper: queryWrapper(queryClient) })
    await settle()
    expect(phoneReads).toBe(1)
    await pass(PHONE_CLOUD_PENDING_POLL_MS)
    expect(phoneReads).toBe(2)
    cleanup()
    queryClient.clear()
    phoneReads = 0

    renderHook(() => usePhoneCloudPending(true), { wrapper: queryWrapper(queryClient) })
    await settle()
    expect(phoneReads).toBe(1)
    await pass(PHONE_CLOUD_PENDING_POLL_MS)
    expect(phoneReads).toBe(1)
    await pass(PHONE_CLOUD_PENDING_IDLE_POLL_MS - PHONE_CLOUD_PENDING_POLL_MS)
    expect(phoneReads).toBe(2)
  })

  it('asks nothing while the app is hidden and at once when it comes back', async () => {
    renderHook(() => usePhoneCloudPending(true, true), { wrapper: queryWrapper(queryClient) })
    await settle()
    expect(phoneReads).toBe(1)

    act(() => setVisibility('hidden'))
    await pass(PHONE_CLOUD_PENDING_POLL_MS * 10)
    expect(phoneReads).toBe(1)

    act(() => setVisibility('visible'))
    await settle()
    expect(phoneReads).toBe(2)
  })
})
