/**
 * Settings → Remote control in the desktop app: Account devices lists the
 * account's computers and phones; Local servers lists this computer, the
 * ones added by address and the local network, and nothing of the account.
 * The account is the built-in server's, so its calls go through the shell
 * (`desktop_cloud_call`) even while the window shows another computer; the
 * list holds the account's servers but not this computer, with their dots
 * and the one in use marked; Use opens a computer through the shell; and the
 * edges (built-in server stopped, not a client) say so. The shell is faked
 * at `invoke`.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'

const realPlatform = await import('@/hooks/use-platform')
const mac = { isTauri: true, os: 'macos', isMacOverlay: false, isFullscreen: false }
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: () => mac, usePlatform: () => mac }))

type Handler = (args?: Record<string, unknown>) => unknown
let handlers: Record<string, Handler> = {}
let calls: Array<{ command: string; args?: Record<string, unknown> }> = []

mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args })
    const handler = handlers[command]
    return handler ? handler(args) : null
  },
}))

const { AccountDevicesSettingsPage } = await import('@/components/settings/pages/settings.account_devices')
const { LocalServersSettingsPage } = await import('@/components/settings/pages/settings.local_servers')
const { AppBackendDialog } = await import('@/components/AppBackendDialog')
const { BUILTIN_STOPPED_COMPUTERS, CANNOT_OPEN_COMPUTERS } = await import('@/components/phone/AccountComputers')
const { queryClient } = await import('@/lib/query-client')

import type { CloudDevice, CloudStatus } from '@/api/cloud'
import type { AppBackendStatus } from '@/lib/app-backend'

const BRIDGE = 'http://127.0.0.1:5999'
const BUILTIN = 'http://127.0.0.1:4082'

const CONNECTED: CloudStatus = { state: 'connected', fingerprint: 'AA11 BB22', signer: true, server: true, client: true, relay: { state: 'online' }, sessions: 0 }
const ME: CloudDevice = { device_id: 'dev-me', fingerprint: 'AA11 BB22', signer: true, me: true, kind: 'macos', server: true, client: true, online: true }
const PHONE: CloudDevice = { device_id: 'dev-phone', fingerprint: 'CC33 DD44', signer: true, me: false, kind: 'ios', server: false, client: true, online: null }
const LINUX: CloudDevice = { device_id: 'dev-linux', fingerprint: '9C02 E1B7', signer: false, me: false, kind: 'linux', server: true, client: false, online: true }
const WINDOWS: CloudDevice = { device_id: 'dev-win', fingerprint: '1111 2222', signer: false, me: false, kind: 'windows', server: true, client: true, online: false }

function app(overrides: Partial<AppBackendStatus> = {}): AppBackendStatus {
  return {
    base_url: BUILTIN,
    mode: 'bundled',
    sidecar_running: true,
    external: false,
    supports_bundled: true,
    servers: [],
    ...overrides,
  }
}

/** The window on the Linux computer, through the account. */
const ON_LINUX = app({ base_url: BRIDGE, mode: 'external', external: true, account_device: { device_id: 'dev-linux', fingerprint: '9C02 E1B7', kind: 'linux' } })

let cloudStatus: CloudStatus
let devices: CloudDevice[]
let backend: AppBackendStatus
/** The route the built-in server's link to the computer in use is on. */
let route = 'relay'

function shell(extra: Record<string, Handler> = {}) {
  handlers = {
    app_backend_status: () => backend,
    app_server_watch_states: () => ({}),
    secure_get_access_key: () => null,
    desktop_cloud_call: (args) => {
      if (backend.sidecar_running === false) throw 'The built-in server is stopped.'
      const path = args?.path
      const body = path === '/status' ? cloudStatus : path === '/devices' ? devices : path === '/direct/setting' ? { on: true, port: 4181 } : null
      return { status: body === null ? 404 : 200, body: JSON.stringify(body ?? { detail: 'Not found' }) }
    },
    cloud_link_route: () => ({ route }),
    ...extra,
  }
}

const originalFetch = globalThis.fetch
const fetched: string[] = []
const originalLocation = window.location
let reloads = 0

beforeEach(() => {
  calls = []
  fetched.length = 0
  reloads = 0
  cloudStatus = CONNECTED
  devices = [ME, PHONE, LINUX, WINDOWS]
  backend = app()
  route = 'relay'
  window.localStorage.clear()
  queryClient.setDefaultOptions({ ...queryClient.getDefaultOptions(), queries: { ...queryClient.getDefaultOptions().queries, retry: false } })
  window.__OAD_API_BASE_URL__ = BRIDGE
  globalThis.fetch = mock(async (input: unknown) => {
    fetched.push(String(input))
    // The page asks which features the server has (Remote control is one).
    if (String(input).includes('/health')) return Response.json({ status: 'ok', version: '3.64.0', capabilities: [] })
    return new Response(null, { status: 204 })
  }) as unknown as typeof fetch
  const { href, origin, protocol, host, hostname, port, pathname, search, hash } = originalLocation
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { href, origin, protocol, host, hostname, port, pathname, search, hash, reload: () => { reloads += 1 }, assign: () => {}, replace: () => {} },
  })
})

afterEach(() => {
  cleanup()
  queryClient.clear()
  globalThis.fetch = originalFetch
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  delete window.__OAD_API_BASE_URL__
})

function page() {
  return render(
    <QueryClientProvider client={queryClient}>
      <AccountDevicesSettingsPage />
    </QueryClientProvider>,
  )
}

function localServers() {
  return render(
    <QueryClientProvider client={queryClient}>
      <LocalServersSettingsPage />
    </QueryClientProvider>,
  )
}

const ran = (command: string) => calls.filter((call) => call.command === command)
const rowOf = (name: string) => screen.getByText(name).closest('[data-server-row]') as HTMLElement

// The status bar's server button opens this dialog: it used to list only
// this computer and the saved servers, never the account's computers.
describe('the Server dialog on the desktop', () => {
  function dialog(open: boolean) {
    return render(
      <QueryClientProvider client={queryClient}>
        <AppBackendDialog open={open} onOpenChange={() => {}} />
      </QueryClientProvider>,
    )
  }

  it('lists the account’s computers, as Settings → Account devices does', async () => {
    shell()
    dialog(true)
    expect(await screen.findByText('Linux · 9C02 E1B7')).toBeTruthy()
    expect(screen.getByText('Windows · 1111 2222')).toBeTruthy()
    expect(within(rowOf('Linux · 9C02 E1B7')).getByRole('button', { name: 'Use Linux · 9C02 E1B7' })).toBeTruthy()
  })

  it('asks the account nothing while it is closed', async () => {
    shell()
    dialog(false)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(ran('desktop_cloud_call')).toEqual([])
  })
})

describe('the account’s computers on the desktop', () => {
  it('lists the account’s computers, with their status and the one in use', async () => {
    backend = ON_LINUX
    shell()
    page()

    expect(await screen.findByText('Linux · 9C02 E1B7')).toBeTruthy()
    expect(screen.getByText('Windows · 1111 2222')).toBeTruthy()
    expect(screen.queryByText('macOS · AA11 BB22')).toBeNull()
    expect(screen.queryByText('iOS · CC33 DD44')).toBeNull()
    const linux = rowOf('Linux · 9C02 E1B7')
    expect(linux.hasAttribute('data-in-use')).toBe(true)
    expect(await within(linux).findByText('Through your account')).toBeTruthy()
    expect(ran('cloud_link_route').at(-1)?.args).toEqual({ deviceId: 'dev-linux' })
    expect(within(linux).getByRole('button', { name: 'Open sessions on Linux · 9C02 E1B7' })).toBeTruthy()
    const windows = rowOf('Windows · 1111 2222')
    expect(within(windows).getByText("Can't reach · from your account")).toBeTruthy()
    expect(within(windows).getByRole('button', { name: 'Use Windows · 1111 2222' })).toBeTruthy()
    // One list, no heading of its own (the page names it), and no This computer: that is on Local servers.
    const headings = screen.queryAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(headings.filter((heading) => /computers|servers/i.test(heading ?? ''))).toEqual([])
    const titles = Array.from(linux.parentElement!.querySelectorAll('[data-server-row]')).map((row) => row.querySelector('span.truncate')?.textContent)
    expect(titles.slice(0, 2)).toEqual(['Linux · 9C02 E1B7', 'Windows · 1111 2222'])
    expect(screen.queryByText('This computer')).toBeNull()
  })

  it('asks this computer for the account while the window shows another one', async () => {
    backend = ON_LINUX
    shell()
    page()
    await screen.findByText('Linux · 9C02 E1B7')

    const paths = ran('desktop_cloud_call').map((call) => call.args?.path)
    expect(paths).toContain('/status')
    expect(paths).toContain('/devices')
    expect(fetched.some((url) => url.includes('/api/cloud/'))).toBe(false)
  })

  it('says Connected, and that it is from the account, for a computer not in use', async () => {
    shell()
    page()
    const linux = await screen.findByText('Linux · 9C02 E1B7')
    expect(within(linux.closest('[data-server-row]') as HTMLElement).getByText('Connected · from your account')).toBeTruthy()
  })

  it('says On your network while the link to the computer in use is direct', async () => {
    backend = ON_LINUX
    route = 'direct'
    shell()
    page()
    const linux = await screen.findByText('Linux · 9C02 E1B7')
    expect(await within(linux.closest('[data-server-row]') as HTMLElement).findByText('On your network')).toBeTruthy()
  })

  it('puts the direct sessions switch with network access on Local servers, under one Local network heading', async () => {
    shell()
    localServers()
    const toggle = await screen.findByRole('switch', { name: /connect directly on this network/i })
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(ran('desktop_cloud_call').some((call) => call.args?.path === '/direct/setting')).toBe(true)
    const section = screen.getByRole('heading', { level: 2, name: 'Local network' }).closest('section')!
    expect(section.contains(toggle)).toBe(true)
    expect(within(section).getByRole('switch', { name: 'Allow devices on your network to connect' })).toBeTruthy()
    // One heading for every way in; the old names are gone.
    for (const old of ["Your account's devices", 'Access from other devices', 'Network access']) {
      expect(screen.queryByRole('heading', { name: old })).toBeNull()
    }
  })

  it('lists the account’s computers, then its phones, each once, under the page title', async () => {
    backend = app({ servers: [{ base_url: 'http://192.168.1.40:4082', name: 'Lab server' }] })
    shell()
    queryClient.setQueryData(['health'], { status: 'ok', version: '3.64.0', capabilities: ['api.cloud'] })
    page()
    expect(screen.getByRole('heading', { level: 1, name: 'Account devices' })).toBeTruthy()
    const phone = await screen.findByText('iOS · CC33 DD44')
    const rows = Array.from(document.querySelectorAll('[data-server-row]'))
    const titles = rows.map((row) => row.querySelector('span.truncate')?.textContent)
    expect(titles).toEqual(['Linux · 9C02 E1B7', 'Windows · 1111 2222', 'iOS · CC33 DD44'])
    // Each device once: no second list of the account's devices, and nothing added by address.
    expect(screen.getAllByText('iOS · CC33 DD44')).toHaveLength(1)
    expect(screen.queryByText('Lab server')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Remote control' })).toBeNull()
    const phoneRow = phone.closest('[data-device-row]') as HTMLElement
    expect(within(phoneRow).getByText('Phone · Can add devices')).toBeTruthy()
    // It fades in with the account's answer (design/motion.md, fast).
    expect(phoneRow.className).toContain('oa-fade-in-fast')
    expect(screen.getByText(/Signed in to your account/)).toBeTruthy()
  })

  it('has one Add a device at the foot of the list, and Sign out after it', async () => {
    shell()
    queryClient.setQueryData(['health'], { status: 'ok', version: '3.64.0', capabilities: ['api.cloud'] })
    page()
    const phone = await screen.findByText('iOS · CC33 DD44')
    const add = screen.getAllByRole('button', { name: 'Add a device' })
    expect(add).toHaveLength(1)
    expect(phone.compareDocumentPosition(add[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add by address' })).toBeNull()
    const signOut = screen.getByRole('button', { name: 'Sign out' })
    expect(add[0].compareDocumentPosition(signOut) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps Local servers to this computer, the ones added by address and the local network', async () => {
    backend = app({ servers: [{ base_url: 'http://192.168.1.40:4082', name: 'Lab server' }] })
    shell()
    queryClient.setQueryData(['health'], { status: 'ok', version: '3.64.0', capabilities: ['api.cloud'] })
    localServers()
    expect(screen.getByRole('heading', { level: 1, name: 'Local servers' })).toBeTruthy()
    expect(await screen.findByText('Lab server')).toBeTruthy()
    const titles = Array.from(document.querySelectorAll('[data-server-row]')).map((row) => row.querySelector('span.truncate')?.textContent)
    expect(titles).toEqual(['This computer', 'Lab server'])
    expect(screen.getByRole('button', { name: 'Add by address' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add a device' })).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Local network' })).toBeTruthy()
  })

  it('offers Remove and Let it add devices in an account computer\'s Details', async () => {
    shell()
    queryClient.setQueryData(['health'], { status: 'ok', version: '3.64.0', capabilities: ['api.cloud'] })
    page()
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Linux · 9C02 E1B7' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Details' }))
    const details = await screen.findByRole('dialog', { name: 'Linux · 9C02 E1B7' })
    expect(within(details).getByRole('button', { name: 'Let it add devices' })).toBeTruthy()
    expect(within(details).getByRole('button', { name: 'Remove…' })).toBeTruthy()
  })

  it('opens a computer through the shell and moves the window to it', async () => {
    shell({
      cloud_open_computer: () => ({ status: ON_LINUX, via: 'account' }),
    })
    page()
    fireEvent.click(await screen.findByRole('button', { name: 'Use Linux · 9C02 E1B7' }))

    await waitFor(() => expect(reloads).toBe(1))
    expect(ran('cloud_open_computer')[0].args).toEqual({ deviceId: 'dev-linux', lanBaseUrl: null })
  })

  it('gives the phone’s message when the computer is offline', async () => {
    shell({
      cloud_open_computer: () => { throw 'This computer is offline, or not signed in to your account.' },
    })
    page()
    fireEvent.click(await screen.findByRole('button', { name: 'Use Windows · 1111 2222' }))

    expect(await screen.findByText('This computer is offline, or not signed in to your account.')).toBeTruthy()
    expect(reloads).toBe(0)
  })

  it('opens a computer once when Use is pressed twice, and clears the last failure on the next try', async () => {
    let fail = true
    shell({
      cloud_open_computer: () => {
        if (fail) throw 'This computer is offline, or not signed in to your account.'
        return { status: ON_LINUX, via: 'account' }
      },
    })
    page()
    const use = await screen.findByRole('button', { name: 'Use Windows · 1111 2222' })
    fireEvent.click(use)
    fireEvent.click(use)
    expect(await screen.findByText('This computer is offline, or not signed in to your account.')).toBeTruthy()
    expect(ran('cloud_open_computer')).toHaveLength(1)

    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Use Windows · 1111 2222' }))
    await waitFor(() => expect(screen.queryByText('This computer is offline, or not signed in to your account.')).toBeNull())
    await waitFor(() => expect(reloads).toBe(1))
  })

  it('says OpenAgentd is stopped on this computer, and starts it', async () => {
    backend = app({ sidecar_running: false })
    shell({ app_start_bundled_backend: () => { backend = app() } })
    page()

    expect(await screen.findByText(BUILTIN_STOPPED_COMPUTERS)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Start' }))
    await waitFor(() => expect(ran('app_start_bundled_backend')).toHaveLength(1))
    expect(await screen.findByText('Linux · 9C02 E1B7')).toBeTruthy()
  })

  it('says a computer signed in without the client role cannot open others', async () => {
    cloudStatus = { ...CONNECTED, client: false } as CloudStatus
    shell()
    page()

    expect(await screen.findByText(CANNOT_OPEN_COMPUTERS)).toBeTruthy()
    expect(ran('desktop_cloud_call').map((call) => call.args?.path)).not.toContain('/devices')
  })

  it('says there is no account here to a guest, and lists nothing of one', async () => {
    cloudStatus = { state: 'guest', notice: null }
    shell()
    page()
    await waitFor(() => expect(ran('desktop_cloud_call').length).toBeGreaterThan(0))
    expect(await screen.findByText('No account here')).toBeTruthy()
    expect(screen.queryByText(/from your account/i)).toBeNull()
    expect(document.querySelector('[data-account-note]')).toBeNull()
  })
})
