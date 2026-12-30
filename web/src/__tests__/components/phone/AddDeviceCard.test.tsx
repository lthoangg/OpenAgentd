/**
 * Adding a device from the phone: the invitation QR code, no copied link,
 * a candidate added only on a tap,
 * the two-proofs notice, and the invitation cancelled when the sheet goes.
 * The shell's commands are faked at `invoke`.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { recordingInvoke, type TauriCall, type TauriHandler } from '@/__tests__/helpers/comp-nz/module-stubs'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { useSkippableTimers } from '@/__tests__/fake-timers'

// A copy, taken before the mock: the module's namespace is live and would read the mock back.
const realPlatform = { ...(await import('@/hooks/use-platform')) }
const phone = { isTauri: true, os: 'ios', isMacOverlay: false, isFullscreen: false }
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => phone, usePlatform: () => phone }))
// A module mock lasts for the whole process: put the real platform back for the files after this one.
afterAll(() => {
  mock.module('@/hooks/use-platform', () => realPlatform)
})

mock.module('uqr', () => ({
  encode: () => ({ data: Array.from({ length: 29 }, () => Array.from({ length: 29 }, () => true)) }),
}))

let scanned = ''
mock.module('@tauri-apps/plugin-barcode-scanner', () => ({
  checkPermissions: async () => 'granted',
  requestPermissions: async () => 'granted',
  scan: async () => ({ content: scanned }),
  cancel: async () => {},
  Format: { QRCode: 'QR_CODE' },
}))

let handlers: Record<string, TauriHandler> = {}
let calls: TauriCall[] = []
mock.module('@tauri-apps/api/core', recordingInvoke(() => handlers, () => calls))

const { AddDeviceCard } = await import('@/components/phone/AddDeviceCard')
const { PhoneAccountContent } = await import('@/components/settings/pages/settings.remote.phone')
const { TaskCards } = await import('@/components/task-cards/TaskCards')
const { useTaskCardStore } = await import('@/stores/useTaskCardStore')
const { queryClient } = await import('@/lib/query-client')
const { INVITE_POLL_MS } = await import('@/components/account/InviteCard')

import type { InvitePoll } from '@/api/phone-cloud'

/** Synthetic: not a real account, slot, or secret. */
const LINK = 'agentd://invite?a=test-account-0000000000&s=test-slot-000000000&k=test-only'
const CANDIDATE = { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', kind: 'linux' }

let poll: InvitePoll
const OPEN = { open: true, onOpen: () => {}, onFold: () => {} }
const review = async () => fireEvent.click(await screen.findByRole('button', { name: 'Review device' }))
const ran = (command: string) => calls.filter((c) => c.command === command)

beforeEach(() => {
  calls = []
  poll = { state: 'waiting' }
  handlers = {
    cloud_invite_start: () => ({ link: LINK, expires_at: Date.now() + 600_000 }),
    cloud_invite_poll: () => poll,
    cloud_invite_cancel: () => null,
    cloud_invite_add: () => ({ state: 'connected', fingerprint: 'AA11 BB22', signer: true }),
    cloud_approve_reject: () => null,
    cloud_status: () => ({ state: 'connected', fingerprint: 'AA11 BB22', signer: true }),
    cloud_devices: () => [{ device_id: 'dev-me', fingerprint: 'AA11 BB22', signer: true, me: true, kind: 'ios' }],
    cloud_pending: () => [],
    cloud_push_register: () => ({}),
  }
})

afterEach(async () => {
  cleanup()
  useTaskCardStore.setState({ invite: null, open: null })
  // Leaving a sheet cancels its invitation a tick later; let that land here.
  await new Promise((resolve) => setTimeout(resolve, 5))
  queryClient.clear()
})

describe('AddDeviceCard', () => {
  it('shows a QR for a new phone, and tells how to scan a computer instead of copying a link', async () => {
    render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
    expect(screen.queryByText(LINK)).toBeNull()

    expect(screen.queryByRole('button', { name: "Can't scan? Use a link" })).toBeNull()
    // The usual way leads: scan the code the new device shows; this code is the other way.
    const scanFirst = screen.getByText(/Does the new device show a QR code\?/).closest('[data-scan-first]')
    expect(scanFirst?.textContent).toContain('Scan QR code on Computers')
    expect(screen.getByText(/Otherwise, scan this code from the new phone/)).toBeTruthy()
    expect(screen.queryByText(/Easier: close this/)).toBeNull()
  })

  it('adds a candidate only when the person taps Add', async () => {
    let closed = false
    // The sheet looks again every 2 s; the test skips those waits.
    const timers = useSkippableTimers({ atLeast: INVITE_POLL_MS })
    try {
      render(<AddDeviceCard card={OPEN} onClose={() => { closed = true }} />)
      await screen.findByRole('img', { name: 'Invitation QR code' })
      poll = { state: 'candidate', candidate: CANDIDATE }
      await act(async () => { timers.skip(INVITE_POLL_MS) })
      await review()
      expect((await screen.findByTestId('invite-candidate')).textContent).toBe('Linux · 9C02 E1B7')
      expect(screen.getByText('Add it only if the new device shows the same Device ID.')).toBeTruthy()
      // Seeing a valid candidate adds nothing by itself.
      await act(async () => { timers.skip(INVITE_POLL_MS) })
      await waitFor(() => expect(ran('cloud_invite_poll').length).toBeGreaterThan(2))
      expect(ran('cloud_invite_add')).toHaveLength(0)
    } finally {
      timers.restore()
    }

    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(ran('cloud_invite_add')).toHaveLength(1))
    expect(ran('cloud_invite_add')[0]?.args).toEqual({ enrollmentId: 'enr-1' })
    await waitFor(() => expect(closed).toBe(true))
    // Added: closing must not cancel the spent invitation.
    expect(ran('cloud_invite_cancel')).toHaveLength(0)
  })

  it('"Not this one" drops the candidate without adding it', async () => {
    poll = { state: 'candidate', candidate: CANDIDATE }
    render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    await review()
    await screen.findByTestId('invite-candidate')
    poll = { state: 'waiting' }
    fireEvent.click(screen.getByRole('button', { name: 'Not this one' }))
    await waitFor(() => expect(ran('cloud_approve_reject')).toHaveLength(1))
    expect(ran('cloud_approve_reject')[0]?.args).toEqual({ enrollmentId: 'enr-1' })
    expect(ran('cloud_invite_add')).toHaveLength(0)
    expect(screen.queryByTestId('invite-candidate')).toBeNull()
  })

  it('shows why "Not this one" failed', async () => {
    poll = { state: 'candidate', candidate: CANDIDATE }
    handlers.cloud_approve_reject = () => { throw new Error('No connection to OpenAgentd. Check your network.') }
    render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    await review()
    await screen.findByTestId('invite-candidate')
    poll = { state: 'waiting' }
    fireEvent.click(screen.getByRole('button', { name: 'Not this one' }))
    expect((await screen.findByRole('alert')).textContent).toContain('No connection to OpenAgentd.')
    expect(ran('cloud_invite_add')).toHaveLength(0)
  })

  it('says someone else has the invitation and offers a new one', async () => {
    poll = { state: 'compromised' }
    render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    expect(await screen.findByText(/Someone else has this invitation, so nobody was added/)).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'Invitation QR code' })).toBeNull()
    expect(ran('cloud_invite_add')).toHaveLength(0)

    poll = { state: 'waiting' }
    fireEvent.click(screen.getByRole('button', { name: 'Show a new code' }))
    expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
    expect(ran('cloud_invite_start')).toHaveLength(2)
  })

  it('cancels the invitation when the sheet closes', async () => {
    let closed = false
    render(<AddDeviceCard card={OPEN} onClose={() => { closed = true }} />)
    await screen.findByRole('img', { name: 'Invitation QR code' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel invitation' }))
    expect(closed).toBe(true)
    await waitFor(() => expect(ran('cloud_invite_cancel')).toHaveLength(1))
  })

  it('cancels the invitation when the sheet goes away without closing', async () => {
    const view = render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    await screen.findByRole('img', { name: 'Invitation QR code' })
    view.unmount()
    await waitFor(() => expect(ran('cloud_invite_cancel')).toHaveLength(1))
  })

  it("keeps the invitation through strict mode's remount", async () => {
    render(<StrictMode><AddDeviceCard card={OPEN} onClose={() => {}} /></StrictMode>)
    await screen.findByRole('img', { name: 'Invitation QR code' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(ran('cloud_invite_start')).toHaveLength(1)
    expect(ran('cloud_invite_cancel')).toHaveLength(0)
  })

  it('cancels an invitation that arrives after the sheet went away', async () => {
    let release: (v: unknown) => void = () => {}
    handlers.cloud_invite_start = () => new Promise((resolve) => { release = resolve })
    const view = render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    await waitFor(() => expect(ran('cloud_invite_start')).toHaveLength(1))
    view.unmount()
    await new Promise((resolve) => setTimeout(resolve, 5))
    release({ link: LINK, expires_at: Date.now() + 600_000 })
    // Once when it left, and again for the invitation that came after.
    await waitFor(() => expect(ran('cloud_invite_cancel')).toHaveLength(2))
  })

  it('cancels the invitation when the app goes to the background', async () => {
    let closed = false
    render(<AddDeviceCard card={OPEN} onClose={() => { closed = true }} />)
    await screen.findByRole('img', { name: 'Invitation QR code' })
    const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    try {
      act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    } finally {
      if (visibility) Object.defineProperty(document, 'visibilityState', visibility)
      else delete (document as { visibilityState?: unknown }).visibilityState
    }
    expect(closed).toBe(true)
    await waitFor(() => expect(ran('cloud_invite_cancel')).toHaveLength(1))
  })

  it('goes on while folded, and says when a device waits', async () => {
    const card = { onOpen: () => {}, onFold: () => {} }
    const view = render(<AddDeviceCard card={{ ...card, open: true }} onClose={() => {}} />)
    await screen.findByRole('img', { name: 'Invitation QR code' })
    poll = { state: 'waiting' }
    view.rerender(<AddDeviceCard card={{ ...card, open: false }} onClose={() => {}} />)
    expect(screen.queryByRole('img', { name: 'Invitation QR code' })).toBeNull()
    expect(screen.getByRole('status').textContent).toContain('Waiting for your new device')
    expect(ran('cloud_invite_cancel')).toHaveLength(0)
    view.rerender(<AddDeviceCard card={{ ...card, open: true }} onClose={() => {}} />)
    expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
    expect(ran('cloud_invite_start')).toHaveLength(1)
  })

  it('reviews from the line, and closing the question adds and cancels nothing', async () => {
    poll = { state: 'candidate', candidate: CANDIDATE }
    let opened = 0
    render(<AddDeviceCard card={{ open: false, onOpen: () => { opened += 1 }, onFold: () => {} }} onClose={() => {}} />)
    await review()
    expect(opened).toBe(1)
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText('A new device wants to join')).toBeTruthy()
    expect(ran('cloud_invite_add')).toHaveLength(0)
    expect(ran('cloud_invite_cancel')).toHaveLength(0)
  })

  it('ends when this phone may no longer add devices', async () => {
    handlers.cloud_status = () => ({ state: 'guest' })
    let closed = false
    render(<AddDeviceCard card={OPEN} onClose={() => { closed = true }} />)
    await waitFor(() => expect(closed).toBe(true))
  })

  it('keeps the matching code as the fallback', async () => {
    render(<AddDeviceCard card={OPEN} onClose={() => {}} />)
    await screen.findByRole('img', { name: 'Invitation QR code' })
    fireEvent.click(screen.getByRole('button', { name: 'Use a matching code instead' }))
    expect(screen.getByText('Sign in')).toBeTruthy()
    expect(screen.getByText(/check the matching code is the same on both screens/)).toBeTruthy()
  })
})

describe('Account page', () => {
  it('lets an approver open Add a device', async () => {
    render(<><PhoneAccountContent /><TaskCards /></>)
    fireEvent.click(await screen.findByRole('button', { name: 'Add a device' }))
    expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
  })
})
