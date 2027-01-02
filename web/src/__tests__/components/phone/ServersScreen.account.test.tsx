/**
 * The phone's Servers screen with an account: the Account section in each
 * state (it is there before any server answers), requests to join, the
 * computers with their dots and In use, and the account bridge never shown
 * as a stray 127.0.0.1 server. The shell is faked at `invoke`.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { recordingInvoke, type TauriCall, type TauriHandler } from '@/__tests__/helpers/comp-nz/module-stubs'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const realPlatform = await import('@/hooks/use-platform')
const phone = { isTauri: true, os: 'ios', isMacOverlay: false, isFullscreen: false }
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => phone, usePlatform: () => phone }))

let scanned = ''
/** What the scanner fails with instead of reading a code; null: it reads `scanned`. */
let scanFails: string | null = null
let cameraPermission: 'granted' | 'denied' = 'granted'
let holdScanOpen = false
let rejectScan: ((reason: string) => void) | undefined
mock.module('@tauri-apps/plugin-barcode-scanner', () => ({
  checkPermissions: async () => cameraPermission,
  requestPermissions: async () => cameraPermission,
  scan: async () => {
    if (holdScanOpen) return new Promise<{ content: string }>((_, reject) => { rejectScan = reject })
    if (scanFails !== null) throw scanFails
    return { content: scanned }
  },
  cancel: async () => { rejectScan?.('cancelled') },
  Format: { QRCode: 'QR_CODE' },
}))

let handlers: Record<string, TauriHandler> = {}
let calls: TauriCall[] = []
mock.module('@tauri-apps/api/core', recordingInvoke(() => handlers, () => calls))

const { ServersScreen } = await import('@/components/phone/ServersScreen')
const { NOT_A_CODE } = await import('@/components/phone/useScanAnyCode')
const { ACCOUNT_COMPUTERS_REFRESH_MS, LINK_ROUTE_REFRESH_MS } = await import('@/components/phone/AccountComputers')
const { queryClient } = await import('@/lib/query-client')
const { resetPhoneCloudPush } = await import('@/queries/phone-cloud')

import type { DeviceRow, PendingRow, PhoneCloudStatus } from '@/api/phone-cloud'
import type { AppBackendStatus } from '@/lib/app-backend'

/** A plain stand-in for window.location whose reload is a mock. */
function fakeLocation(real: Location, reload: () => void): Location {
  const { href, origin, protocol, host, hostname, port, pathname, search, hash } = real
  return { href, origin, protocol, host, hostname, port, pathname, search, hash, reload, assign: () => {}, replace: () => {} } as unknown as Location
}

const BRIDGE = 'http://127.0.0.1:5999'
const LAN = 'http://192.168.1.20:4082'
const NAS = 'http://192.168.1.30:4082'

const GUEST: PhoneCloudStatus = { state: 'guest', notice: null, supported: true }
const CONNECTED: PhoneCloudStatus = { state: 'connected', fingerprint: 'AA11 BB22', signer: true }
const ME: DeviceRow = { device_id: 'dev-me', fingerprint: 'AA11 BB22', signer: true, me: true, kind: 'ios', server: false, client: true, online: null }
const MAC: DeviceRow = { device_id: 'dev-mac', fingerprint: '3F9A 21C4', signer: true, me: false, kind: 'macos', server: true, client: true, online: true }
const LINUX: DeviceRow = { device_id: 'dev-linux', fingerprint: '9C02 E1B7', signer: false, me: false, kind: 'linux', server: true, client: false, online: false }

function app(overrides: Partial<AppBackendStatus> = {}): AppBackendStatus {
  return {
    base_url: NAS,
    mode: 'external',
    sidecar_running: false,
    external: true,
    supports_bundled: false,
    servers: [{ base_url: NAS, name: 'Home NAS' }],
    ...overrides,
  }
}

let status: PhoneCloudStatus

function shell(initial: PhoneCloudStatus, extra: Record<string, TauriHandler> = {}, backend: AppBackendStatus = app()) {
  status = initial
  handlers = {
    cloud_status: () => status,
    cloud_push_register: () => ({}),
    cloud_devices: () => [ME],
    cloud_pending: () => [],
    app_backend_status: () => backend,
    app_server_watch_states: () => ({}),
    secure_get_access_key: () => null,
    ...extra,
  }
}

const originalFetch = globalThis.fetch
/** Origins whose `/api/health/live` does not answer. */
let dead = new Set<string>()

beforeEach(() => {
  calls = []
  dead = new Set()
  cameraPermission = 'granted'
  holdScanOpen = false
  rejectScan = undefined
  scanFails = null
  window.localStorage.clear()
  resetPhoneCloudPush()
  queryClient.setDefaultOptions({ ...queryClient.getDefaultOptions(), queries: { ...queryClient.getDefaultOptions().queries, retry: false } })
  window.__OAD_API_BASE_URL__ = NAS
  globalThis.fetch = mock(async (input: unknown) => {
    const url = String(input)
    if ([...dead].some((origin) => url.startsWith(origin))) throw new TypeError('Load failed')
    return new Response(null, { status: 204 })
  }) as unknown as typeof fetch
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  globalThis.fetch = originalFetch
  delete window.__OAD_API_BASE_URL__
})

const ran = (command: string) => calls.filter((call) => call.command === command)
const headings = () => screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent)
const rowOf = (name: string) => screen.getByText(name).closest('[data-server-row]') as HTMLElement

describe('the first screen of a new phone', () => {
  it('offers Scan QR code first and primary, says where the code lives, and keeps Sign in for the first device', async () => {
    scanned = 'agentd://invite?a=test-account-0000000000&s=test-slot-000000000&k=test-only'
    shell(GUEST, { cloud_join_invite: () => { status = { state: 'invited', fingerprint: 'AA11 BB22', kind: 'ios' }; return status } }, app({ servers: [] }))
    render(<ServersScreen active />)

    expect(await screen.findByText('Use your computers on this phone')).toBeTruthy()
    // Scan comes first and is the primary action; the intro says where the
    // code lives on the computer, and Sign in stays for the first device.
    const scanButton = screen.getByRole('button', { name: 'Scan QR code' })
    const signInButton = screen.getByRole('button', { name: 'Sign in' })
    expect(scanButton.getAttribute('data-variant')).toBe('primary')
    expect(scanButton.compareDocumentPosition(signInButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(signInButton.getAttribute('data-variant')).not.toBe('primary')
    expect(screen.getByText('In OpenAgentd on your computer, open Settings → Account devices → Add a device.')).toBeTruthy()
    expect(screen.getByText('Setting up your first device? Sign in.')).toBeTruthy()
    // The sign-in-first intro and the scan hint do not repeat on this card.
    expect(screen.queryByText(/Sign in with the account your computer uses/)).toBeNull()
    expect(screen.queryByText('Scan the code your computer shows under Add a device.')).toBeNull()
    // No code of its own: the device already in the account shows the code.
    expect(screen.queryByRole('img')).toBeNull()
    expect(ran('cloud_sign_in')).toHaveLength(0)

    // Scanning the computer's code joins from right here.
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    await waitFor(() => expect(ran('cloud_join_invite')).toHaveLength(1))
    expect(await screen.findByRole('heading', { name: 'Approve on the device that showed the code' })).toBeTruthy()
  })

  it('lets the user cancel the QR scan from the first screen', async () => {
    holdScanOpen = true
    shell(GUEST, {}, app({ servers: [] }))
    render(<ServersScreen active />)

    await screen.findByRole('heading', { name: 'Use your computers on this phone' })
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    try {
      await waitFor(() => expect(document.documentElement.hasAttribute('data-qr-scanning')).toBe(true))
      const viewfinder = await screen.findByRole('dialog', { name: 'Scan QR code' })
      fireEvent.click(within(viewfinder).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Scan QR code' })).toBeNull())
    } finally {
      await act(async () => { rejectScan?.('cancelled') })
    }
    expect(document.documentElement.hasAttribute('data-qr-scanning')).toBe(false)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: 'Scan QR code' })).toBeTruthy()
  })

  it('explains denied camera access on the first screen', async () => {
    cameraPermission = 'denied'
    shell(GUEST, {}, app({ servers: [] }))
    render(<ServersScreen active />)

    await screen.findByRole('heading', { name: 'Use your computers on this phone' })
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))

    const alert = (await screen.findByRole('alert')).textContent
    expect(alert).toContain('Camera access is off.')
    // It says how to allow the camera, and the way in without it.
    expect(alert).toContain('Turn it on for OpenAgentd in Settings')
    expect(alert).toContain('or sign in instead')
  })

  it('shows scan failures on the first screen with the scanner error behind Details', async () => {
    scanFails = 'No camera available on this device'
    shell(GUEST, {}, app({ servers: [] }))
    render(<ServersScreen active />)

    await screen.findByRole('heading', { name: 'Use your computers on this phone' })
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))

    expect((await screen.findByRole('alert')).textContent).toContain("Couldn't scan. Try again.")
    expect(screen.queryByText(scanFails)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from scanning' }))
    expect(screen.getByText(scanFails)).toBeTruthy()
  })

  it('steps aside to the Computers screen for the local network', async () => {
    shell(GUEST, {}, app({ servers: [] }))
    render(<ServersScreen active />)

    fireEvent.click(await screen.findByRole('button', { name: 'Connect on the local network instead' }))
    expect(await screen.findByRole('button', { name: 'Add by address' })).toBeTruthy()
  })

  /** Joins from the first screen; the account then has these devices. */
  const joinWith = async (devices: DeviceRow[]) => {
    shell({ state: 'invited', fingerprint: 'AA11 BB22', kind: 'ios' }, {
      cloud_devices: () => devices,
      cloud_open_computer: () => { throw new Error('x') },
    }, app({ servers: [] }))
    render(<ServersScreen active />)
    await screen.findByRole('heading', { name: 'Approve on the device that showed the code' })
    status = CONNECTED
    await act(async () => { await queryClient.invalidateQueries() })
    await screen.findByText("You're all set. Your computers are below.")
  }

  it("opens the account's only computer once joined, once", async () => {
    await joinWith([ME, MAC])
    await waitFor(() => expect(ran('cloud_open_computer')).toHaveLength(1))
    expect(ran('cloud_open_computer')[0].args).toEqual({ deviceId: 'dev-mac', lanBaseUrl: null })
    // It failed: the row says why, and it is not tried again by itself.
    expect(await screen.findByRole('alert')).toBeTruthy()
    await act(async () => { await queryClient.invalidateQueries() })
    expect(ran('cloud_open_computer')).toHaveLength(1)
  })

  it('leaves the choice to the person with two computers, or one that cannot be reached', async () => {
    for (const devices of [[ME, MAC, LINUX], [ME, LINUX]]) {
      await joinWith(devices)
      await screen.findByText('Linux · 9C02 E1B7')
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
      expect(ran('cloud_open_computer')).toHaveLength(0)
      cleanup()
      queryClient.clear()
    }
  })

  it('opens nothing by itself on a phone that was already signed in', async () => {
    shell(CONNECTED, { cloud_devices: () => [ME, MAC] }, app({ servers: [] }))
    render(<ServersScreen active />)
    await screen.findByText('macOS · 3F9A 21C4')
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)) })
    expect(ran('cloud_open_computer')).toHaveLength(0)
  })
})

describe('Account section', () => {
  it('offers a guest one Sign in row under the one list of computers; the setup is in the sheet', async () => {
    shell(GUEST, { cloud_sign_in: () => status })
    render(<ServersScreen active onOpenSessions={() => {}} />)

    const row = await screen.findByRole('button', { name: /Sign in\s*Use your computers from anywhere/ })
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Scan QR code' })).toHaveLength(1)
    // One Scan QR code, beside Add by address in the bar at the bottom.
    const bar = document.querySelector<HTMLElement>('[data-computers-actions]')!
    expect(within(bar).getAllByRole('button').map((button) => button.textContent)).toEqual(['Add by address', 'Scan QR code'])
    const nas = await screen.findByText('Home NAS')
    // The screen's large title heads the list; Remote control is the only section under it.
    expect(headings()).toEqual(['Remote control'])
    const account = screen.getByRole('heading', { level: 2, name: 'Remote control' })
    expect(nas.compareDocumentPosition(account) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(row)
    const sheet = await screen.findByRole('dialog', { name: 'Remote control' })
    expect(within(sheet).getByRole('button', { name: 'Sign in' })).toBeTruthy()
    expect(within(sheet).getByRole('button', { name: 'Scan QR code' })).toBeTruthy()
    expect(within(sheet).queryByRole('img')).toBeNull()
    // Nothing is asked of the account until Sign in.
    expect(ran('cloud_sign_in')).toHaveLength(0)
  })

  it('shows the notice that made the phone a guest again', async () => {
    shell({ state: 'guest', notice: 'revoked', supported: true })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('This device was removed from your account.')).toBeTruthy()
  })

  it('shows nothing where accounts are not supported', async () => {
    shell({ state: 'guest', notice: null, supported: false })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    await waitFor(() => expect(ran('cloud_status').length).toBeGreaterThan(0))
    expect(headings()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  })

  it('says why where the shell gives a reason accounts are not supported', async () => {
    shell({ state: 'guest', notice: null, supported: false, unsupported: 'Accounts need Android 11 or later.' })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('Accounts need Android 11 or later.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
  })

  it('keeps a half-finished sign-in one tap away, on its step', async () => {
    const cases: Array<[PhoneCloudStatus, string]> = [
      [{ state: 'signing_in', user_code: 'WXYZ-1234', url: 'https://account.openagentd.dev/device', fingerprint: 'f', expires_in: 600 }, 'Finish in your browser'],
      [{ state: 'recovery', code: 'AAAAA-BBBBB', check: [1, 2] }, 'Save your recovery code'],
      [{ state: 'joining', fingerprint: 'f', code: '418207' }, 'Approve on a device in your account'],
      [{ state: 'invited', fingerprint: 'f', kind: 'ios' }, 'Approve on the device that showed the code'],
    ]
    for (const [state, line] of cases) {
      shell(state)
      const view = render(<ServersScreen active onOpenSessions={() => {}} />)
      expect(await screen.findByText('Finish signing in')).toBeTruthy()
      expect(screen.getByText(line)).toBeTruthy()
      view.unmount()
      queryClient.clear()
    }
    shell(cases[1][0])
    render(<ServersScreen active onOpenSessions={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /Finish signing in/ }))
    const sheet = await screen.findByRole('dialog', { name: 'Remote control' })
    expect(await within(sheet).findByRole('heading', { name: 'Save your recovery code' })).toBeTruthy()
  })

  it('says what a signed-in account is: the only device, or how many', async () => {
    shell(CONNECTED)
    const first = render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('This phone · Can add devices')).toBeTruthy()
    first.unmount()
    queryClient.clear()

    shell(CONNECTED, { cloud_devices: () => [ME, MAC, LINUX] })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('3 devices')).toBeTruthy()
    // The account's computers are a group of the list, apart from the one in
    // use. Copy diagnostics comes last, for the account's connections.
    expect(headings()).toEqual(['Remote control', 'Connection'])
    const mac = await screen.findByText('macOS · 3F9A 21C4')
    expect(mac.closest('[data-computer-group]')?.getAttribute('data-computer-group')).toBe('account')
    expect(screen.getByText('Home NAS').closest('[data-computer-group]')?.getAttribute('data-computer-group')).toBe('connected')
  })

  it('says when the account is closing or unavailable', async () => {
    shell({ state: 'closing', fingerprint: 'f', deletes_at: null })
    const first = render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('Scheduled for deletion · remote access paused')).toBeTruthy()
    first.unmount()
    queryClient.clear()
    shell({ state: 'unavailable', fingerprint: 'f' })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('Unavailable · remote access paused')).toBeTruthy()
  })

  it('shows an approver each device that wants to join, with Review', async () => {
    const pending: PendingRow = { enrollment_id: 'enr-1', fingerprint: '9C02 E1B7', country: 'VN', created_at: Date.now() - 5_000, expires_at: null, kind: 'macos' }
    shell(CONNECTED, { cloud_pending: () => [pending], cloud_approve_begin: () => new Promise(() => {}) })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('A new computer wants to join')).toBeTruthy()
    expect(screen.getByText('macOS · 9C02 E1B7 · VN · just now')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).getByText('Add this device?')).toBeTruthy()
  })

  it('does not ask a member for requests', async () => {
    shell({ ...CONNECTED, signer: false })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('This phone')).toBeTruthy()
    expect(ran('cloud_pending')).toHaveLength(0)
  })
})

describe('the account’s computers, in the one list', () => {
  it('tells a phone with no computer yet how to add one', async () => {
    shell(CONNECTED)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await screen.findByText('No computers in your account yet')).toBeTruthy()
    expect(screen.getByText('On your computer, open OpenAgentd, go to Settings → Account devices and sign in. This phone then asks you to approve it.')).toBeTruthy()
  })

  it('shows online and offline from the account, and no dot when it cannot say', async () => {
    shell(CONNECTED, { cloud_devices: () => [ME, MAC, LINUX, { ...LINUX, device_id: 'dev-win', fingerprint: '1111 2222', kind: 'windows', online: null }] })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('macOS · 3F9A 21C4')
    expect(within(rowOf('macOS · 3F9A 21C4')).getByText('Connected')).toBeTruthy()
    expect(within(rowOf('macOS · 3F9A 21C4')).getByText('Connected · from your account')).toBeTruthy()
    expect(within(rowOf('Linux · 9C02 E1B7')).getByText("Can't reach", { selector: '[data-status-dot] span' })).toBeTruthy()
    expect(within(rowOf('Linux · 9C02 E1B7')).getByText("Can't reach · from your account")).toBeTruthy()
    expect(rowOf('Windows · 1111 2222').querySelector('[data-status-dot]')).toBeNull()
    expect(within(rowOf('Windows · 1111 2222')).getByText('From your account')).toBeTruthy()
    // A computer added by address says so the same way.
    expect(within(rowOf('Home NAS')).getByText(/· added by address$/)).toBeTruthy()
  })

  it('still tries to open a computer the account calls offline', async () => {
    shell(CONNECTED, { cloud_devices: () => [ME, LINUX], cloud_open_computer: () => { throw new Error('This computer is offline, or not signed in to your account.') } })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Use Linux · 9C02 E1B7' }))
    expect((await screen.findByRole('alert')).textContent).toContain('This computer is offline')
    expect(ran('cloud_open_computer')).toHaveLength(1)
  })

  it('puts the computer the app is on through the account under In use, with no stray 127.0.0.1 row', async () => {
    const onOpenSessions = mock(() => {})
    shell(CONNECTED, { cloud_devices: () => [ME, MAC, LINUX], cloud_link_route: () => ({ route: 'relay' }) }, app({ base_url: BRIDGE, account_device: { device_id: 'dev-mac', fingerprint: '3F9A 21C4', kind: 'macos' } }))
    window.__OAD_API_BASE_URL__ = BRIDGE
    render(<ServersScreen active onOpenSessions={onOpenSessions} />)
    await screen.findByText('Home NAS')
    await screen.findByText('macOS · 3F9A 21C4')
    const mac = rowOf('macOS · 3F9A 21C4')
    expect(mac.hasAttribute('data-in-use')).toBe(true)
    expect(mac.closest('[data-computer-group]')?.getAttribute('data-computer-group')).toBe('connected')
    expect(rowOf('Linux · 9C02 E1B7').hasAttribute('data-in-use')).toBe(false)
    expect(screen.queryByText('Not saved in this list')).toBeNull()
    expect(screen.queryByText(BRIDGE)).toBeNull()
    fireEvent.click(within(mac).getByRole('button', { name: 'Open sessions on macOS · 3F9A 21C4' }))
    expect(onOpenSessions).toHaveBeenCalledTimes(1)
  })

  it('titles a computer by its own name as soon as the app has read it, while the screen is up', async () => {
    const onMac = app({ base_url: BRIDGE, account_device: { device_id: 'dev-mac', fingerprint: '3F9A 21C4', kind: 'macos' } })
    shell(CONNECTED, { cloud_devices: () => [ME, MAC], cloud_link_route: () => ({ route: 'relay' }) }, onMac)
    window.__OAD_API_BASE_URL__ = BRIDGE
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('macOS · 3F9A 21C4')

    // What reading the name does (`ComputerNameSync`): the shell remembers it,
    // and the app's status carries it.
    act(() => { queryClient.setQueryData(['app-backend-status'], { ...onMac, computer_names: { 'dev-mac': 'Work' } }) })

    expect(await screen.findByText('Work')).toBeTruthy()
    expect(screen.queryByText('macOS · 3F9A 21C4')).toBeNull()
  })

  it('keeps a saved server and the account computer on one machine apart: two rows, never merged', async () => {
    window.localStorage.setItem('openagentd.cloud.lanComputers', JSON.stringify({ '3F9A21C4': LAN }))
    shell(CONNECTED, { cloud_devices: () => [ME, MAC] }, app({ servers: [{ base_url: NAS, name: 'Home NAS' }, { base_url: LAN, name: 'Studio Mac' }] }))
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('macOS · 3F9A 21C4')
    // The account computer keeps its own title; the saved server keeps its row.
    expect(screen.getAllByText('Studio Mac')).toHaveLength(1)
    expect(rowOf('Studio Mac')).not.toBe(rowOf('macOS · 3F9A 21C4'))
    // Opening the account computer sends no saved address to the shell.
    shell(CONNECTED, { cloud_devices: () => [ME, MAC], cloud_open_computer: () => { throw new Error('x') } }, app({ servers: [{ base_url: NAS, name: 'Home NAS' }, { base_url: LAN, name: 'Studio Mac' }] }))
    fireEvent.click(within(rowOf('macOS · 3F9A 21C4')).getByRole('button', { name: 'Use macOS · 3F9A 21C4' }))
    await waitFor(() => expect(ran('cloud_open_computer')).toHaveLength(1))
    expect(ran('cloud_open_computer')[0].args).toEqual({ deviceId: 'dev-mac', lanBaseUrl: null })
  })

  it('refreshes the computers every 30 s while the screen is up', async () => {
    const realSetInterval = window.setInterval
    // The pending requests' own timer runs at the same interval: run every one.
    const ticks: Array<() => void> = []
    window.setInterval = ((fn: () => void, ms: number) => {
      if (ms === ACCOUNT_COMPUTERS_REFRESH_MS) ticks.push(fn)
      return 1
    }) as unknown as typeof window.setInterval
    try {
      shell(CONNECTED, { cloud_devices: () => [ME, MAC] })
      render(<ServersScreen active onOpenSessions={() => {}} />)
      await screen.findByText('macOS · 3F9A 21C4')
      const before = ran('cloud_devices').length
      expect(ticks.length).toBeGreaterThan(0)
      await act(async () => { ticks.forEach((tick) => tick()) })
      await waitFor(() => expect(ran('cloud_devices').length).toBe(before + 1))
    } finally {
      window.setInterval = realSetInterval
    }
  })
})

describe('the route in use', () => {
  const BRIDGED = () => app({ base_url: BRIDGE, account_device: { device_id: 'dev-mac', fingerprint: '3F9A 21C4', kind: 'macos' } })
  const computerRow = async (subtitle: string) => (await screen.findByText(subtitle)).closest('[data-server-row]') as HTMLElement

  it('names the route the link is on, and follows it with no reload', async () => {
    let route = 'direct'
    const realSetInterval = window.setInterval
    let tick: (() => void) | null = null
    window.setInterval = ((fn: () => void, ms: number) => {
      if (ms === LINK_ROUTE_REFRESH_MS) tick = fn
      return 1
    }) as unknown as typeof window.setInterval
    const reload = mock(() => {})
    const realLocation = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: fakeLocation(realLocation, reload) })
    try {
      window.__OAD_API_BASE_URL__ = BRIDGE
      shell(CONNECTED, { cloud_devices: () => [ME, MAC], cloud_link_route: () => ({ route }) }, BRIDGED())
      render(<ServersScreen active onOpenSessions={() => {}} />)
      const row = await computerRow('On your network')
      expect(row.hasAttribute('data-in-use')).toBe(true)
      expect(ran('cloud_link_route')[0].args).toEqual({ deviceId: 'dev-mac' })
      // Wi-Fi off: the link moved to the relay.
      route = 'relay'
      await act(async () => { tick?.() })
      expect(await computerRow('Through your account')).toBe(row)
      // Back home.
      route = 'direct'
      await act(async () => { tick?.() })
      expect(await computerRow('On your network')).toBe(row)
      expect(reload).not.toHaveBeenCalled()
      expect(ran('cloud_open_computer')).toHaveLength(0)
    } finally {
      window.setInterval = realSetInterval
      Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
    }
  })

  it('says when the link is reconnecting or down', async () => {
    window.__OAD_API_BASE_URL__ = BRIDGE
    shell(CONNECTED, { cloud_devices: () => [ME, MAC], cloud_link_route: () => ({ route: 'down' }) }, BRIDGED())
    render(<ServersScreen active onOpenSessions={() => {}} />)
    expect(await computerRow("Can't reach it · Retrying…")).toBeTruthy()
  })

  it('never shows a route for a computer not in use, and has no home network button', async () => {
    shell(CONNECTED, { cloud_devices: () => [ME, MAC] })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    const row = await computerRow('Connected · from your account')
    expect(within(row).queryByText(/On your network|Through your account/)).toBeNull()
    expect(within(row).queryByRole('button', { name: /Use home network/ })).toBeNull()
    expect(ran('cloud_link_route')).toHaveLength(0)
  })
})

describe('one QR scanner for all three kinds of code', () => {
  const INVITE = 'agentd://invite?a=test-account-0000000000&s=test-slot-000000000&k=test-only'
  const INVITED: PhoneCloudStatus = { state: 'invited', fingerprint: 'AA11 BB22', kind: 'ios' }

  it('joins with a scanned invitation, shows the Joining step, and lands on the computers once added', async () => {
    scanned = INVITE
    shell(GUEST, {
      cloud_join_invite: () => { status = INVITED; return INVITED },
      cloud_devices: () => [ME, MAC],
    })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Use your computers from anywhere')
    fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])

    await waitFor(() => expect(ran('cloud_join_invite')).toHaveLength(1))
    expect(ran('cloud_join_invite')[0].args).toEqual({ link: INVITE })
    const sheet = await screen.findByRole('dialog', { name: 'Remote control' })
    expect(within(sheet).getByRole('heading', { name: 'Approve on the device that showed the code' })).toBeTruthy()

    // The other device adds this phone.
    status = CONNECTED
    await act(async () => { await queryClient.refetchQueries({ queryKey: ['phone-cloud', 'status'] }) })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Approve on the device that showed the code' })).toBeNull())
    expect(await screen.findByText('macOS · 3F9A 21C4')).toBeTruthy()
    // Closing the sheet costs happy-dom a few busy seconds on a loaded machine.
  }, 15_000)

  it('says a scanned invitation did not join and what to do, with the shell text behind Details', async () => {
    scanned = INVITE
    shell(GUEST, { cloud_join_invite: () => { throw new Error('relay: invite slot expired (410)') } })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Use your computers from anywhere')
    fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])

    expect(await screen.findByText("Couldn't join with this code. Ask for a new code on the computer, then scan it.")).toBeTruthy()
    expect(screen.queryByText(/invite slot expired/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from joining' }))
    expect(screen.getByText(/invite slot expired/)).toBeTruthy()
  })

  it('says a scan failed, with the scanner text behind Details, instead of saying nothing', async () => {
    scanFails = 'No camera available on this device (e.g., iOS Simulator)'
    try {
      shell(GUEST)
      render(<ServersScreen active onOpenSessions={() => {}} />)
      await screen.findByText('Home NAS')
      fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])

      expect(await screen.findByText("Couldn't scan. Try again.")).toBeTruthy()
      expect(screen.queryByText(/No camera available/)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Details of the error from scanning' }))
      expect(screen.getByText(/No camera available/)).toBeTruthy()
    } finally {
      scanFails = null
    }
  })

  it('fills the add form from a connect code', async () => {
    scanned = 'openagentd://connect?url=http%3A%2F%2F192.168.1.40%3A4082&key=k'
    shell(GUEST)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    expect(await screen.findByText('Scanned from another device. Check the address, then connect.')).toBeTruthy()
    expect(ran('cloud_join_invite')).toHaveLength(0)
  })

  it('names all three kinds when the code is none of them', async () => {
    scanned = 'https://example.com/not-a-code'
    shell(GUEST)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])
    expect((await screen.findByRole('alert')).textContent).toBe(NOT_A_CODE)
    expect(NOT_A_CODE).toContain('new iPhone, iPad or computer')
    expect(NOT_A_CODE).toContain('connect code')
  })

  it('does not suggest signing in when the camera is off for a phone already in the account', async () => {
    cameraPermission = 'denied'
    shell(CONNECTED)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))

    const alert = (await screen.findByRole('alert')).textContent
    expect(alert).toContain('Camera access is off.')
    expect(alert).toContain('Turn it on for OpenAgentd in Settings')
    expect(alert).not.toContain('sign in instead')
  })

  it('does not suggest signing in when the camera is off on a phone whose accounts are not supported', async () => {
    cameraPermission = 'denied'
    shell({ state: 'guest', notice: null, supported: false, unsupported: 'Accounts need Android 11 or later.' })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Accounts need Android 11 or later.')
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))

    const alert = (await screen.findByRole('alert')).textContent
    expect(alert).toContain('Camera access is off.')
    expect(alert).toContain('Turn it on for OpenAgentd in Settings')
    expect(alert).not.toContain('sign in instead')
  })

  it('opens Add this computer for a sign-in code when this phone approves', async () => {
    scanned = 'agentd://add?c=BCDFGHJK&d=test-device-000000000&k=test-only'
    shell(CONNECTED, {
      cloud_add_scanned: () => null,
      cloud_invite_poll: () => ({ state: 'waiting' }),
      cloud_invite_cancel: () => null,
    })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    // Until the new device answers, the phone does not know what it is.
    expect(await screen.findByRole('dialog', { name: 'Add this device?' })).toBeTruthy()
    await waitFor(() => expect(ran('cloud_add_scanned')).toHaveLength(1))
    expect(ran('cloud_add_scanned')[0].args).toEqual({ link: scanned })
    expect(ran('cloud_join_invite')).toHaveLength(0)
  })

  it.each<{ initial: PhoneCloudStatus; message: string }>([
    // With no other device that can add devices: the recovery code is the way back.
    { initial: { ...CONNECTED, signer: false }, message: "This iPhone can't add devices. No device in your account can add devices. Use your recovery code to get back in." },
    { initial: { ...GUEST, supported: false }, message: 'Adding devices is not available on this phone.' },
    { initial: { ...GUEST, supported: false, unsupported: 'Accounts need Android 11 or later.' }, message: 'Accounts need Android 11 or later.' },
  ])('explains why this phone cannot add a computer (%o)', async ({ initial, message }) => {
    scanned = 'agentd://add?c=BCDFGHJK&d=test-device-000000000&k=test-only'
    shell(initial)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])
    expect((await screen.findByRole('alert')).textContent).toContain(message)
    expect(ran('cloud_add_scanned')).toHaveLength(0)
  })

  it('names the devices that can add devices when this phone cannot', async () => {
    scanned = 'agentd://add?c=BCDFGHJK&d=test-device-000000000&k=test-only'
    shell({ ...CONNECTED, signer: false }, { cloud_devices: () => [{ ...ME, signer: false }, { ...MAC, name: 'Studio Mac' }] })
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    await waitFor(() => expect(ran('cloud_devices').length).toBeGreaterThan(0))
    fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain("This iPhone can't add devices.")
    expect(alert.textContent).toContain('Add it from Studio Mac, or let this one add devices there.')
    expect(alert.textContent).toContain('Use your recovery code')
  })

  describe('a phone that is not signed in yet', () => {
    const ADD = 'agentd://add?c=BCDFGHJK&d=test-device-000000000&k=test-only'
    const addHandlers = {
      cloud_add_scanned: () => null,
      cloud_invite_poll: () => ({ state: 'waiting' }),
      cloud_invite_cancel: () => null,
      // The sheet asks for this phone's own code as it opens.
      cloud_sign_in: () => status,
    }
    const signedIn = async (next: PhoneCloudStatus) => {
      status = next
      await act(async () => { await queryClient.refetchQueries({ queryKey: ['phone-cloud', 'status'] }) })
    }

    it('signs in, then adds the computer it scanned without scanning again', async () => {
      scanned = ADD
      shell(GUEST, addHandlers)
      render(<ServersScreen active onOpenSessions={() => {}} />)
      await screen.findByText('Use your computers from anywhere')
      fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])

      const sheet = await screen.findByRole('dialog', { name: 'Remote control' })
      expect(within(sheet).getByText('Sign in on this phone. Then it adds the device you scanned.')).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(ran('cloud_add_scanned')).toHaveLength(0)

      await signedIn(CONNECTED)
      expect(await screen.findByRole('dialog', { name: 'Add this device?' })).toBeTruthy()
      await waitFor(() => expect(ran('cloud_add_scanned')).toHaveLength(1))
      expect(ran('cloud_add_scanned')[0].args).toEqual({ link: ADD })
      expect(screen.queryByRole('dialog', { name: 'Remote control' })).toBeNull()
    }, 15_000)

    it('carries on from a sign-in already under way', async () => {
      scanned = ADD
      shell({ state: 'joining', fingerprint: 'AA11 BB22', code: '418207' }, addHandlers)
      render(<ServersScreen active onOpenSessions={() => {}} />)
      await screen.findByText('Home NAS')
      fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])
      expect(await screen.findByRole('dialog', { name: 'Remote control' })).toBeTruthy()

      await signedIn(CONNECTED)
      expect(await screen.findByRole('dialog', { name: 'Add this device?' })).toBeTruthy()
    }, 15_000)

    it('says why when the phone joined without approving devices', async () => {
      scanned = ADD
      shell(GUEST, addHandlers)
      render(<ServersScreen active onOpenSessions={() => {}} />)
      await screen.findByText('Use your computers from anywhere')
      fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])
      await screen.findByRole('dialog', { name: 'Remote control' })

      await signedIn({ ...CONNECTED, signer: false })
      expect((await screen.findByRole('alert')).textContent).toContain("can't add devices")
      expect(screen.queryByRole('dialog', { name: 'Add this device?' })).toBeNull()
      expect(ran('cloud_add_scanned')).toHaveLength(0)
    }, 15_000)

    it('forgets the computer when the sign-in is cancelled', async () => {
      scanned = ADD
      shell(GUEST, addHandlers)
      render(<ServersScreen active onOpenSessions={() => {}} />)
      await screen.findByText('Use your computers from anywhere')
      fireEvent.click(screen.getAllByRole('button', { name: 'Scan QR code' })[0])
      await screen.findByRole('dialog', { name: 'Remote control' })

      // The sign-in starts, then the person cancels it: back to guest.
      await signedIn({ state: 'signing_in', user_code: 'ABCD-EFGH', url: 'https://account.openagentd.dev/device', fingerprint: 'AA11 BB22', expires_in: 600 })
      expect(await screen.findByRole('heading', { name: 'Finish in your browser' })).toBeTruthy()
      await signedIn(GUEST)
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'Finish in your browser' })).toBeNull())
      await signedIn(CONNECTED)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(screen.queryByRole('dialog', { name: 'Add this device?' })).toBeNull()
      expect(ran('cloud_add_scanned')).toHaveLength(0)
    }, 15_000)
  })

  it('does not join a second account from a phone already in one', async () => {
    scanned = INVITE
    shell(CONNECTED)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    fireEvent.click(screen.getByRole('button', { name: 'Scan QR code' }))
    expect((await screen.findByRole('alert')).textContent).toContain('already in your account')
    expect(ran('cloud_join_invite')).toHaveLength(0)
  })
})

describe('the bottom bar and the keyboard', () => {
  afterEach(() => document.documentElement.removeAttribute('data-keyboard-open'))

  it('steps aside while the keyboard is up, so the add form above it stays uncovered', async () => {
    shell(GUEST)
    render(<ServersScreen active onOpenSessions={() => {}} />)
    await screen.findByText('Home NAS')
    const bar = () => document.querySelector('[data-computers-actions]')

    fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: 'Add by address' }))
    expect(await screen.findByText('Add a computer by address')).toBeTruthy()
    act(() => document.documentElement.setAttribute('data-keyboard-open', ''))
    await waitFor(() => expect(bar()).toBeNull())
    expect(screen.getByText('Add a computer by address')).toBeTruthy()

    act(() => document.documentElement.removeAttribute('data-keyboard-open'))
    await waitFor(() => expect(bar()).not.toBeNull())
  })
})
