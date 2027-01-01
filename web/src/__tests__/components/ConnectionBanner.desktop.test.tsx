/**
 * On desktop the connection banner also offers a way back (desktop mockup
 * 12.2): Retry checks now, and the desktop app can start (or switch to) its
 * built-in server. A phone keeps its one action, Switch computer.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const refetch = mock(() => Promise.resolve())
let status: Record<string, unknown> = {}
let isPhone = false
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => isPhone }))
mock.module('@/queries/useHealthQuery', () => ({
  useHealthQuery: () => ({ isSuccess: false, isError: true, isPending: false, refetch }),
  useBackendStatusQuery: () => ({ data: status }),
}))
type SwitchResult = { ok: true; status: null; reload: boolean } | { ok: false; cancelled: boolean; error: string }
const connectBundledBackend = mock(async (): Promise<SwitchResult> => ({ ok: true, status: null, reload: false }))
mock.module('@/lib/backend-switch', () => ({ connectBundledBackend, reloadForBackendSwitch: () => {} }))
mock.module('@/components/AppBackendDialog', () => ({ AppBackendDialog: () => <div>Server picker</div> }))

const { ConnectionBanner } = await import('@/components/ConnectionBanner')
const { useServersScreenStore } = await import('@/stores/useServersScreenStore')

const BUNDLED = { mode: 'bundled', base_url: 'http://127.0.0.1:4082', sidecar_running: false, external: false, supports_bundled: true, servers: [] }

beforeEach(() => {
  isPhone = false
  status = BUNDLED
  refetch.mockClear()
  connectBundledBackend.mockClear()
  connectBundledBackend.mockImplementation(async () => ({ ok: true, status: null, reload: false }))
})
afterEach(cleanup)

describe('ConnectionBanner on desktop', () => {
  it('checks again at once from Reconnect', () => {
    render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('starts OpenAgentd on this computer when it is not running', async () => {
    render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Start it' }))
    await waitFor(() => expect(connectBundledBackend).toHaveBeenCalledTimes(1))
  })

  it('keeps Start it off while it starts, and opens the picker when the start fails', async () => {
    let fail: (result: SwitchResult) => void = () => {}
    connectBundledBackend.mockImplementation(() => new Promise<SwitchResult>((resolve) => { fail = resolve }))
    render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Start it' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Start it' }) as HTMLButtonElement).disabled).toBe(true))
    expect(screen.queryByText('Server picker')).toBeNull()

    fail({ ok: false, cancelled: false, error: 'no' })
    expect(await screen.findByText('Server picker')).toBeTruthy()
  })

  it('leaves the picker closed when the person cancels the start', async () => {
    connectBundledBackend.mockImplementation(async () => ({ ok: false, cancelled: true, error: '' }))
    render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Start it' }))
    await waitFor(() => expect((screen.getByRole('button', { name: 'Start it' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.queryByText('Server picker')).toBeNull()
  })

  it('offers this computer when another one is down', () => {
    status = { ...BUNDLED, mode: 'external', base_url: 'http://192.168.1.20:8000', external: true, sidecar_running: false }
    render(<ConnectionBanner />)
    expect(screen.getByRole('button', { name: 'Use this computer' })).toBeTruthy()
  })

  it('only retries when this computer is already running', () => {
    status = { ...BUNDLED, sidecar_running: true }
    render(<ConnectionBanner />)
    expect(screen.queryByRole('button', { name: /Start it|Use this computer/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy()
  })

  it('offers nothing built-in outside the desktop app', () => {
    status = { ...BUNDLED, supports_bundled: false }
    render(<ConnectionBanner />)
    expect(screen.queryByRole('button', { name: /Start it|Use this computer/ })).toBeNull()
  })

  it('keeps a phone to one action', () => {
    isPhone = true
    render(<ConnectionBanner />)
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Switch computer'])
  })

  // 390pt leaves room for about 25 characters beside Switch computer; the
  // spinner already says it is trying again.
  it('says it short on a phone so the one line is not cut', () => {
    isPhone = true
    render(<ConnectionBanner />)
    expect(screen.getByRole('alert').querySelector('p')?.textContent).toBe("Can't reach OpenAgentd")
  })

  it('names an unreachable remote computer short on a phone', () => {
    isPhone = true
    status = { ...BUNDLED, mode: 'remote', external: true, base_url: 'http://mini.local:4082' }
    render(<ConnectionBanner />)
    expect(screen.getByRole('alert').querySelector('p')?.textContent).toMatch(/^Can't reach .+[^.…]$/)
  })

  it('sends a phone to its Computers screen, not a dialog', () => {
    isPhone = true
    const before = useServersScreenStore.getState().request
    render(<ConnectionBanner />)
    fireEvent.click(screen.getByRole('button', { name: 'Switch computer' }))
    expect(useServersScreenStore.getState().request).toBe(before + 1)
    expect(useServersScreenStore.getState().prefill).toBeNull()
  })
})
