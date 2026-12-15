/**
 * The phone answers notification taps from the shell's queue: at launch
 * (a tap that started the app), when the app comes back, and when the shell
 * says a tap arrived. A session tap opens on the computer it came from.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render, waitFor } from '@testing-library/react'

const realPlatform = await import('@/hooks/use-platform')
const phone = { isTauri: true, os: 'ios', isMacOverlay: false, isFullscreen: false }
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => phone, usePlatform: () => phone }))

let queued: unknown[] = []
let cloudStatus: Record<string, unknown> = { state: 'guest', notice: null, supported: true }
let statusReads = 0
let pendingReads = 0
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command === 'notification_take_taps') {
      const taps = queued
      queued = []
      return taps
    }
    if (command === 'cloud_status') {
      statusReads += 1
      return cloudStatus
    }
    if (command === 'cloud_pending') {
      pendingReads += 1
      return [{ id: 'r1', created_at: 1 }]
    }
    throw new Error(`unexpected command: ${command}`)
  },
}))

let tapped: (() => void) | null = null
mock.module('@tauri-apps/api/event', () => ({
  listen: async (event: string, cb: () => void) => {
    if (event === 'notification-tapped') tapped = cb
    return () => { if (event === 'notification-tapped') tapped = null }
  },
}))

let outcome: 'opened' | 'switching' = 'opened'
const openSessionOnServer = mock(async (..._args: unknown[]) => outcome)
mock.module('@/lib/open-on-server', () => ({ openSessionOnServer, sessionServerOpenInFlight: () => false }))

const { PhoneCloudSync } = await import('@/hooks/use-phone-cloud-sync')
const { rememberNotificationTarget } = await import('@/lib/notification-taps')
const { queryClient } = await import('@/lib/query-client')

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
  document.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  window.localStorage.clear()
  queued = []
  cloudStatus = { state: 'guest', notice: null, supported: true }
  statusReads = 0
  pendingReads = 0
  tapped = null
  openSessionOnServer.mockClear()
  outcome = 'opened'
  setVisibility('visible')
})

afterEach(() => {
  cleanup()
  queryClient.clear()
})

describe('notification taps on the phone', () => {
  it('opens the session of a push that launched the app, on the computer that sent it', async () => {
    queued = [{ kind: 'session', session: 's-linux', sender: 'dev-linux' }]
    render(<PhoneCloudSync />)
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(1))
    expect(openSessionOnServer.mock.calls[0][0]).toEqual({ sessionId: 's-linux', deviceId: 'dev-linux' })
  })

  it('holds an answer chosen on a push action while a server switch reloads the app', async () => {
    outcome = 'switching'
    queued = [{ kind: 'session', session: 's-linux', sender: 'dev-linux', question: 'q1', answer: 'Yes' }]
    render(<PhoneCloudSync />)
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    const { takeNotificationAnswer } = await import('@/lib/notification-answer')
    expect(takeNotificationAnswer('s-linux')).toEqual({ sessionId: 's-linux', questionId: 'q1', answer: 'Yes' })
  })

  it('opens an app notification tapped after a relaunch, from what it remembered', async () => {
    rememberNotificationTarget(42, { sessionId: 's-lan', baseUrl: 'http://192.168.1.30:4082' })
    queued = [{ kind: 'local', id: 42 }, { kind: 'local', id: 7 }]
    render(<PhoneCloudSync />)
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(1))
    expect(openSessionOnServer.mock.calls[0][0]).toEqual({ sessionId: 's-lan', baseUrl: 'http://192.168.1.30:4082' })
  })

  it('answers a tap while the app runs, when the shell says one arrived or the app comes back', async () => {
    render(<PhoneCloudSync />)
    await waitFor(() => expect(tapped).not.toBeNull())
    expect(openSessionOnServer).not.toHaveBeenCalled()

    queued = [{ kind: 'session', session: 's1', sender: 'dev-mac' }]
    tapped?.()
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(1))

    queued = [{ kind: 'session', session: 's2' }]
    setVisibility('hidden')
    setVisibility('visible')
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(2))
    expect(openSessionOnServer.mock.calls[1][0]).toEqual({ sessionId: 's2' })
  })

  it('opens only the newest of several taps, and the same tap reported twice once', async () => {
    queued = [{ kind: 'session', session: 'old', sender: 'dev-mac' }, { kind: 'session', session: 'new', sender: 'dev-mac' }]
    render(<PhoneCloudSync />)
    await waitFor(() => expect(openSessionOnServer).toHaveBeenCalledTimes(1))
    expect(openSessionOnServer.mock.calls[0][0]).toEqual({ sessionId: 'new', deviceId: 'dev-mac' })

    queued = [{ kind: 'session', session: 'new', sender: 'dev-mac' }]
    tapped?.()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(openSessionOnServer).toHaveBeenCalledTimes(1)
  })

  it('opens the requests an approval tap that launched the app points at, once the status says this phone signs', async () => {
    cloudStatus = { state: 'connected', fingerprint: 'f', signer: true }
    queued = [{ kind: 'approval' }]
    render(<PhoneCloudSync />)
    await waitFor(() => expect(pendingReads).toBe(1))
  })

  it('drops an approval tap this phone cannot answer, instead of opening it after a later sign-in', async () => {
    queued = [{ kind: 'approval' }]
    render(<PhoneCloudSync />)
    await waitFor(() => expect(statusReads).toBeGreaterThan(0))
    await waitFor(() => expect(queued).toEqual([]))
    await new Promise((resolve) => setTimeout(resolve, 20))

    cloudStatus = { state: 'connected', fingerprint: 'f', signer: true }
    await queryClient.refetchQueries()
    await waitFor(() => expect(statusReads).toBeGreaterThan(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(pendingReads).toBe(0)
  })
})
