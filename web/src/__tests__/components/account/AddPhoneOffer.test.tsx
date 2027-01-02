/** The one-time offer to add a phone, after a reply finished in the desktop app. The shell is faked at `invoke`. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { recordingInvoke, type TauriCall } from '@/__tests__/helpers/comp-nz/module-stubs'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'

const realPlatform = await import('@/hooks/use-platform')
let isTauri = true
const platform = () => ({ isTauri, os: 'macos', isMacOverlay: false, isFullscreen: false })
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: platform, usePlatform: platform }))

let calls: TauriCall[] = []
let status: Record<string, unknown> = {}
let devices: Array<Record<string, unknown>> = []
const answer = (body: unknown) => ({ status: 200, body: JSON.stringify(body) })
/** Synthetic: not a real invitation. */
const INVITE = 'agentd://invite?a=offer-test&s=slot-1&k=test-only'
mock.module('@tauri-apps/api/core', recordingInvoke(() => ({
  desktop_cloud_call: (args: unknown) => {
    const path = (args as { path: string }).path
    if (path === '/devices') return answer(devices)
    if (path === '/invite/start') return answer({ link: INVITE, slot_id: 'slot-1', expires_at: Date.now() + 600_000 })
    if (path === '/invite/poll') return answer({ state: 'waiting' })
    return answer(status)
  },
  cloud_approval_proof: () => 'app-proof',
}), () => calls))

const { AddPhoneOffer, ADD_PHONE_ANSWERED_KEY } = await import('@/components/account/AddPhoneOffer')
const { queryClient } = await import('@/lib/query-client')
const { TaskCards } = await import('@/components/task-cards/TaskCards')
const { useTaskCardStore } = await import('@/stores/useTaskCardStore')
const { useAgentStore } = await import('@/stores/useAgentStore')

const CONNECTED = { state: 'connected', fingerprint: 'f', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 }
const ME = { device_id: 'me', fingerprint: 'AA11', signer: true, server: true, client: true, me: true, kind: 'macos' }
const IPHONE = { device_id: 'ph', fingerprint: 'BB22', signer: true, server: false, client: true, me: false, kind: 'ios' }
const LINE = 'Use your sessions from your phone'

beforeEach(() => {
  isTauri = true
  calls = []
  status = CONNECTED
  devices = [ME]
  window.localStorage.clear()
  queryClient.clear()
})
afterEach(async () => {
  cleanup()
  useTaskCardStore.setState({ invite: null, open: null })
  // Leaving the card cancels its invitation a tick later: land it before the next test's calls.
  await new Promise((resolve) => setTimeout(resolve, 5))
})

/** The session on screen: its lead's state, and whether it holds a reply. */
const lead = (state: 'working' | 'idle', types: string[]) => {
  useAgentStore.setState({ sessionId: 's1', leadName: 'lead', agentStreams: { lead: { status: state, blocks: types.map((type, i) => ({ id: String(i), type, content: 'x' })) } } } as never)
}
const show = () => render(<QueryClientProvider client={queryClient}><AddPhoneOffer /><TaskCards /></QueryClientProvider>)
const finishReply = async () => {
  await act(async () => { lead('working', ['user']) })
  await act(async () => { lead('idle', ['user', 'text']) })
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)) })
/** The invitation calls the card made, by path. */
const inviteCalls = (path: string) => calls.filter((c) => c.command === 'desktop_cloud_call' && (c.args as { path: string }).path === path)

describe('AddPhoneOffer', () => {
  it('asks nothing of the account until a reply finishes, then offers a phone and creates no invitation', async () => {
    lead('idle', [])
    show()
    await settle()
    await act(async () => { lead('working', ['user', 'text']) })
    await settle()
    expect(calls).toEqual([])
    await finishReply()
    expect(await screen.findByText(LINE)).toBeTruthy()
    expect(inviteCalls('/invite/start')).toEqual([])
  })

  it('offers it for a reply that finished before it was mounted', async () => {
    lead('idle', ['user', 'text'])
    show()
    expect(await screen.findByText(LINE)).toBeTruthy()
  })

  it('opens the invitation QR at once, and never offers again', async () => {
    show()
    await finishReply()
    fireEvent.click(await screen.findByRole('button', { name: 'Add your phone' }))
    expect(await screen.findByRole('img', { name: 'Invitation QR code' })).toBeTruthy()
    expect(screen.queryByRole('img', { name: 'QR code to get the app' })).toBeNull()
    expect(inviteCalls('/invite/start')).toHaveLength(1)
    expect(window.localStorage.getItem(ADD_PHONE_ANSWERED_KEY)).toBe('1')
    cleanup()
    show()
    await finishReply()
    await settle()
    expect(screen.queryByText(LINE)).toBeNull()
  })

  it('stays away after Not now', async () => {
    show()
    await finishReply()
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(screen.queryByText(LINE)).toBeNull())
    await finishReply()
    await settle()
    expect(screen.queryByText(LINE)).toBeNull()
  })

  it('is not offered signed out, where this computer cannot add devices, or with a phone already there', async () => {
    const cases: Array<() => void> = [
      () => { status = { state: 'guest', notice: null } },
      () => { status = { ...CONNECTED, signer: false } },
      () => { devices = [ME, IPHONE] },
      () => { isTauri = false },
    ]
    for (const set of cases) {
      isTauri = true
      status = CONNECTED
      devices = [ME]
      set()
      show()
      await finishReply()
      await settle()
      expect(screen.queryByText(LINE)).toBeNull()
      cleanup()
      queryClient.clear()
    }
  })
})
