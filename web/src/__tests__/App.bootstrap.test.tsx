import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { fakeTimeouts } from './helpers/fake-timers'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import App from '@/App'
import { setupServer } from '@/__tests__/msw'

const TEST_BACKEND_URL = 'http://10.0.2.2:8000'

let statusPayload: { base_url: string; token?: string | null; external?: boolean; sidecar_running?: boolean; supports_bundled?: boolean; backend_starting?: boolean; backend_failed?: boolean } | null = { base_url: TEST_BACKEND_URL }
let resolveBundledRestart: (() => void) | null = null
interface BackendReadyEvent {
  payload: { base_url: string; token?: string | null }
}
interface BackendErrorEvent {
  payload: { message: string }
}

let backendReadyListener: ((event: BackendReadyEvent) => void) | null = null
let backendErrorListener: ((event: BackendErrorEvent) => void) | null = null
let resolveSecureKey: (() => void) | null = null
let routerMounted = false
let preloadsAtFirstRouterRender: number | null = null
const preloadConnectedAppMock = mock(() => {})
let clipboardError: Error | null = null
const writeClipboardMock = mock(async () => {
  if (clipboardError) throw clipboardError
})

const invokeMock = mock(async (...args: unknown[]) => {
  const command = String(args[0])
  if (command === 'app_backend_status') return statusPayload
  if (command === 'secure_get_access_key') {
    await new Promise<void>((resolve) => { resolveSecureKey = resolve })
    return 'secure-key'
  }
  if (command === 'app_use_bundled_backend') {
    await new Promise<void>((resolve) => { resolveBundledRestart = resolve })
    return null
  }
  if (command === 'backend_logs_path') return '/tmp/openagentd/backend.log'
  throw new Error(`unexpected command: ${command}`)
})

mock.module('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}))

// The broadcast `listen()` from `@tauri-apps/api/event` must NOT be used for
// `backend-ready` — it registers with `target: { kind: 'Any' }`, which every
// window's emit matches regardless of which window Rust targeted. Only
// `getCurrentWebviewWindow().listen(...)` (window-scoped target) should
// receive it. This mock intentionally does not wire `backend-ready` through
// the broadcast `listen`, so a regression back to the broadcast API would
// leave `backendReadyListener` unset and fail the readiness test below.
const listenMock = mock(() => {
  return Promise.resolve(() => {})
})

const windowListenMock = mock((...args: unknown[]) => {
  const event = String(args[0])
  const callback = args[1] as ((event: BackendReadyEvent | BackendErrorEvent) => void) | undefined
  if (event === 'backend-ready' && callback) {
    backendReadyListener = callback as (event: BackendReadyEvent) => void
  }
  if (event === 'backend-error' && callback) {
    backendErrorListener = callback as (event: BackendErrorEvent) => void
  }
  return Promise.resolve(() => {
    if (event === 'backend-ready') backendReadyListener = null
    if (event === 'backend-error') backendErrorListener = null
  })
})

mock.module('@tauri-apps/api/event', () => ({
  listen: listenMock,
}))

mock.module('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ listen: windowListenMock }),
}))

mock.module('@tanstack/react-router', () => ({
  RouterProvider: () => {
    if (!routerMounted) preloadsAtFirstRouterRender = preloadConnectedAppMock.mock.calls.length
    routerMounted = true
    return null
  },
}))

mock.module('@/components/UpdateCard', () => ({
  UpdateCard: () => null,
}))

mock.module('@/lib/connected-app-preload', () => ({
  preloadConnectedApp: preloadConnectedAppMock,
}))

mock.module('@/components/AppBackendDialog', () => ({
  AppBackendDialog: ({ open }: { open: boolean }) => open ? <div role="dialog">Server chooser</div> : null,
}))
// App loads the dialog lazily; the flow under test is the recovery screen's.
mock.module('@/components/LazyAppBackendDialog', () => ({
  AppBackendDialog: ({ open }: { open: boolean }) => open ? <div role="dialog">Server chooser</div> : null,
}))

let os: 'macos' | 'windows' = 'macos'
const platform = () => ({ isTauri: true, os, isMacOverlay: os === 'macos', isFullscreen: false })
const realPlatform = await import('@/hooks/use-platform')
mock.module('@/hooks/use-platform', () => ({ ...realPlatform, getPlatform: platform, usePlatform: platform }))
const closeWindow = mock(async () => {})
const startDragging = mock(async () => {})
mock.module('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ close: closeWindow, startDragging, isMaximized: async () => false, onResized: async () => () => {} }),
}))
let isPhone = false
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => isPhone }))
mock.module('@/components/phone/LazyServersScreen', () => ({
  ServersScreen: () => <div data-testid="servers-screen">Servers</div>,
}))
// The startup screen's Back after a switch: the switch back itself is tested
// in backend-switch.test.tsx.
const realBackendSwitch = await import('@/lib/backend-switch')
let returnOutcome: 'switching' | 'cancelled' | 'failed' = 'switching'
const returnFromBackendSwitchMock = mock(async (..._args: unknown[]) => returnOutcome)
mock.module('@/lib/backend-switch', () => ({ ...realBackendSwitch, returnFromBackendSwitch: returnFromBackendSwitchMock }))

beforeEach(() => {
  isPhone = false
  os = 'macos'
  returnOutcome = 'switching'
  returnFromBackendSwitchMock.mockClear()
  window.sessionStorage.clear()
  delete window.__OAD_API_BASE_URL__
  delete window.__OAD_TOKEN__
  window.localStorage.clear()
  statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: true, external: false }
  backendReadyListener = null
  backendErrorListener = null
  resolveSecureKey = null
  resolveBundledRestart = null
  routerMounted = false
  preloadsAtFirstRouterRender = null
  preloadConnectedAppMock.mockClear()
  clipboardError = null
  writeClipboardMock.mockClear()
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: writeClipboardMock },
  })
  invokeMock.mockClear()
})

afterEach(() => {
  cleanup()
  delete window.__OAD_API_BASE_URL__
  delete window.__OAD_TOKEN__
  window.localStorage.clear()
})

// The booted app probes the backend; no backend runs here, so its requests
// fail as network errors instead of opening sockets.
const server = setupServer()
beforeAll(() => server.listen())
afterAll(() => server.close())

describe('App backend bootstrap', () => {
  it('waits for an external backend credential before mounting the router', async () => {
    statusPayload = { base_url: TEST_BACKEND_URL, external: true, sidecar_running: false }
    render(<App />)

    await waitFor(() => expect(resolveSecureKey).not.toBeNull())
    expect(routerMounted).toBe(false)
    await act(async () => resolveSecureKey?.())
    await waitFor(() => expect(routerMounted).toBe(true))
  })

  it('starts background preloading after the backend is ready', async () => {
    render(<App />)

    await waitFor(() => expect(routerMounted).toBe(true))
    await waitFor(() => expect(preloadConnectedAppMock).toHaveBeenCalledTimes(1))
  })

  it('starts preloading before the app shell first renders', async () => {
    render(<App />)

    await waitFor(() => expect(routerMounted).toBe(true))
    expect(preloadsAtFirstRouterRender).toBe(1)
  })

  it('warms the new backend after an automatic restart', async () => {
    render(<App />)
    await waitFor(() => expect(preloadConnectedAppMock).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(backendReadyListener).not.toBeNull())

    await act(async () => {
      backendReadyListener?.({ payload: { base_url: 'http://127.0.0.1:50123', token: 'desktop-token' } })
    })

    await waitFor(() => expect(preloadConnectedAppMock).toHaveBeenCalledTimes(2))
  })

  it('hydrates and remembers the active mobile app backend URL on app startup', async () => {
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: true }
    render(<App />)

    await waitFor(() => {
      expect(window.__OAD_API_BASE_URL__).toBe(TEST_BACKEND_URL)
    })
    expect(window.localStorage.getItem('openagentd.activeBackendUrl')).toBe(TEST_BACKEND_URL)
  })

  it('hydrates the desktop token after a force reload page load', async () => {
    statusPayload = { base_url: TEST_BACKEND_URL, token: 'desktop-token', sidecar_running: true, external: false }

    render(<App />)

    await waitFor(() => {
      expect(window.__OAD_API_BASE_URL__).toBe(TEST_BACKEND_URL)
      expect(window.__OAD_TOKEN__).toBe('desktop-token')
    })
  })

  it('clears a stale bundled token before activating an external backend', async () => {
    window.__OAD_TOKEN__ = 'stale-bundled-token'
    statusPayload = { base_url: 'http://192.168.1.20:4082', external: true, sidecar_running: false }

    render(<App />)

    await waitFor(() => {
      expect(window.__OAD_API_BASE_URL__).toBe('http://192.168.1.20:4082')
      expect(window.__OAD_TOKEN__).toBeUndefined()
    })
  })

  it('leaves the default web API base URL when no app backend is configured', async () => {
    statusPayload = null

    render(<App />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalled())
    expect(window.__OAD_API_BASE_URL__).toBeUndefined()
  })

  it('hydrates the backend URL when desktop reports readiness after the window opens', async () => {
    statusPayload = { base_url: '', sidecar_running: false, external: false }

    render(<App />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalled())
    expect(window.__OAD_API_BASE_URL__).toBeUndefined()

    backendReadyListener?.({ payload: { base_url: TEST_BACKEND_URL, token: 'ready-token' } })

    await waitFor(() => {
      expect(window.__OAD_API_BASE_URL__).toBe(TEST_BACKEND_URL)
      expect(window.__OAD_TOKEN__).toBe('ready-token')
    })
  })

  it('listens for backend-ready on this window only, never via the app-wide broadcast listener', async () => {
    // Regression guard for the two-window bug: switching window B's backend
    // must not affect window A. `getCurrentWebviewWindow().listen(...)`
    // registers a window-scoped target that Tauri's event filter respects;
    // the generic `listen()` from `@tauri-apps/api/event` registers
    // `target: { kind: 'Any' }` and would receive every window's emit.
    render(<App />)

    await waitFor(() => expect(backendReadyListener).not.toBeNull())
    expect(listenMock).not.toHaveBeenCalledWith('backend-ready', expect.anything())
  })

  it('does not finish bootstrap for bundled desktop mode until the sidecar is running', async () => {
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false }

    render(<App />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalled())
    expect(document.querySelector('[aria-label="Loading OpenAgentd"]')).toBeTruthy()
    expect(window.__OAD_API_BASE_URL__).toBeUndefined()

    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: true, external: false, token: 'desktop-token' }

    await waitFor(() => {
      expect(window.__OAD_API_BASE_URL__).toBe(TEST_BACKEND_URL)
      expect(window.__OAD_TOKEN__).toBe('desktop-token')
    })
  })

  it('allows external desktop backends to bootstrap without waiting for a sidecar', async () => {
    statusPayload = { base_url: 'http://192.168.1.20:4082', sidecar_running: false, external: true }

    render(<App />)

    await waitFor(() => {
      expect(window.__OAD_API_BASE_URL__).toBe('http://192.168.1.20:4082')
    })
  })

  it('keeps saying where a server switch is going after its reload, until the server is up', async () => {
    window.sessionStorage.setItem('openagentd.backendSwitch', JSON.stringify({ name: 'the built-in server', detail: "Running sessions continue once it's up.", at: Date.now() }))
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false }

    render(<App />)

    await waitFor(() => expect(invokeMock).toHaveBeenCalled())
    const loading = document.querySelector('[aria-label="Loading OpenAgentd"]')!
    expect(loading.textContent).toContain('Switching to the built-in server…')
    expect(loading.textContent).not.toContain('Starting OpenAgentd')

    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: true, external: false, token: 'desktop-token' }
    await waitFor(() => expect(routerMounted).toBe(true))
    expect(window.sessionStorage.getItem('openagentd.backendSwitch')).toBeNull()
  })

  it('has Back on "Switching to …" after the reload: it forgets the switch and goes back to the server it came from', async () => {
    const from = { kind: 'server', baseUrl: 'http://192.168.1.20:4082', name: 'Studio' }
    window.sessionStorage.setItem('openagentd.backendSwitch', JSON.stringify({ name: 'this computer', at: Date.now(), from }))
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false }
    returnOutcome = 'failed'
    render(<App />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalled())

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(window.sessionStorage.getItem('openagentd.backendSwitch')).toBeNull()
    expect(screen.getByText('Starting OpenAgentd…')).toBeTruthy()
    await waitFor(() => expect(returnFromBackendSwitchMock).toHaveBeenCalledWith(from))
    // It could not go back either: the server chooser, so nothing traps the person.
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it("has Back on a phone's \"Switching to …\" after the reload: it shows the Computers list", async () => {
    isPhone = true
    window.sessionStorage.setItem('openagentd.backendSwitch', JSON.stringify({ name: 'Mac', detail: 'Your computer', at: Date.now() }))
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false, backend_starting: true }
    render(<App />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalled())
    const loading = screen.getByRole('status', { name: 'Loading OpenAgentd' })
    expect(loading.textContent).toContain('Switching to Mac…')
    // The app's shape, the same screen the switch showed before its reload.
    expect(loading.hasAttribute('data-phone-shell-skeleton')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(screen.getByTestId('servers-screen')).toBeTruthy()
    expect(window.sessionStorage.getItem('openagentd.backendSwitch')).toBeNull()
    expect(returnFromBackendSwitchMock).not.toHaveBeenCalled()
  })

  it('shows recovery immediately when the native shell reports a startup error', async () => {
    statusPayload = { base_url: '', sidecar_running: false, external: false, backend_starting: true }
    render(<App />)
    await waitFor(() => expect(backendErrorListener).not.toBeNull())

    await act(async () => {
      backendErrorListener?.({ payload: { message: 'Sidecar handshake failed' } })
    })

    expect(screen.getByText("OpenAgentd couldn't start on this computer.")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('recovers when startup failed before the webview error listener attached', async () => {
    statusPayload = {
      base_url: '',
      sidecar_running: false,
      backend_starting: false,
      backend_failed: true,
      external: false,
      supports_bundled: true,
    }

    render(<App />)

    await waitFor(() => {
      expect(screen.getByText("OpenAgentd couldn't start on this computer.")).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('drops back to recovery when the bundled backend dies after startup', async () => {
    // The desktop crash watcher sends backend-error once its automatic
    // restarts are exhausted; a ready UI must not keep talking to a dead port.
    render(<App />)
    await waitFor(() => expect(routerMounted).toBe(true))
    await waitFor(() => expect(backendErrorListener).not.toBeNull())

    await act(async () => {
      backendErrorListener?.({ payload: { message: 'The local backend stopped unexpectedly (exit status: 101).' } })
    })

    expect(screen.getByText("OpenAgentd couldn't start on this computer.")).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('follows an automatically restarted bundled backend to its new port', async () => {
    render(<App />)
    await waitFor(() => expect(routerMounted).toBe(true))
    await waitFor(() => expect(backendReadyListener).not.toBeNull())

    await act(async () => {
      backendReadyListener?.({ payload: { base_url: 'http://127.0.0.1:50123', token: 'desktop-token' } })
    })

    await waitFor(() => expect(window.__OAD_API_BASE_URL__).toBe('http://127.0.0.1:50123'))
    expect(window.__OAD_TOKEN__).toBe('desktop-token')
  })

  it('keeps waiting through a slow first-run sidecar startup before offering recovery', async () => {
    const timers = fakeTimeouts()
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false }

    render(<App />)
    await act(async () => { await Promise.resolve() })
    expect(invokeMock).toHaveBeenCalled()
    await act(async () => { timers.tick(15_000) })

    expect(screen.queryByText('OpenAgentd is taking longer than usual to start.')).toBeNull()

    await act(async () => { timers.tick(45_000) })

    expect(screen.getByText('OpenAgentd is taking longer than usual to start.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Use another computer' })).toBeTruthy()
    timers.restore()
  })

  it('shows a phone with no server its Servers screen at once, with no dialog', async () => {
    isPhone = true
    statusPayload = { base_url: '', sidecar_running: false, external: true }
    render(<App />)
    expect(await screen.findByTestId('servers-screen')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use another computer' })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps a phone on the app-shaped screen while its saved server connects, Servers only after a long wait', async () => {
    isPhone = true
    const timers = fakeTimeouts()
    try {
      statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false, backend_starting: true }
      render(<App />)
      await act(async () => { await Promise.resolve() })
      const loading = screen.getByRole('status', { name: 'Loading OpenAgentd' })
      // Rulebook 10: the chat's outline, not the logo.
      expect(loading.hasAttribute('data-phone-shell-skeleton')).toBe(true)
      expect(loading.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0)
      expect(loading.querySelector('svg[aria-label="OpenAgentd"], [title="OpenAgentd"]')).toBeNull()
      await act(async () => { timers.tick(5_000) })
      expect(screen.queryByTestId('servers-screen')).toBeNull()
      await act(async () => { timers.tick(5_000) })
      expect(screen.getByTestId('servers-screen')).toBeTruthy()
    } finally {
      timers.restore()
    }
  })

  it('forgets a phone\'s Servers screen once the app ran: a later drop shows the loading screen again', async () => {
    isPhone = true
    const timers = fakeTimeouts()
    try {
      statusPayload = { base_url: TEST_BACKEND_URL, token: 'desktop-token', sidecar_running: false, external: false, backend_starting: true }
      render(<App />)
      await act(async () => { await Promise.resolve() })
      await act(async () => { timers.tick(10_000) })
      expect(screen.getByTestId('servers-screen')).toBeTruthy()

      // The server comes up after all, and the app starts.
      statusPayload = { base_url: TEST_BACKEND_URL, token: 'desktop-token', sidecar_running: true, external: false }
      await act(async () => { timers.tick(400) })
      for (let i = 0; i < 10 && !routerMounted; i++) await act(async () => { await Promise.resolve() })
      expect(routerMounted).toBe(true)
      expect(screen.queryByTestId('servers-screen')).toBeNull()

      // The backend dies later: the loading screen, not the Servers screen the first wait left behind.
      await act(async () => { backendErrorListener?.({ payload: { message: 'The local backend stopped unexpectedly.' } }) })
      expect(screen.queryByTestId('servers-screen')).toBeNull()
      expect(screen.getByRole('status', { name: 'Loading OpenAgentd' })).toBeTruthy()
    } finally {
      timers.restore()
    }
  })

  // The Windows window has no system frame: without these it could not be closed.
  it('has the window buttons while the Windows app starts and when it could not', async () => {
    os = 'windows'
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false, backend_starting: true }
    render(<App />)
    const starting = await screen.findByText('Starting OpenAgentd…')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(closeWindow).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(starting, { buttons: 1 })
    expect(startDragging).toHaveBeenCalledTimes(1)

    await waitFor(() => expect(backendErrorListener).not.toBeNull())
    act(() => backendErrorListener?.({ payload: { message: 'boom' } }))
    await screen.findByText("OpenAgentd couldn't start on this computer.")
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1)
  })

  it('says it is starting, with the way to another computer as a link', async () => {
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false }
    render(<App />)
    await waitFor(() => expect(invokeMock).toHaveBeenCalled())

    expect(screen.getByText('Starting OpenAgentd…')).toBeTruthy()
    expect(screen.queryByText(/Connecting|server/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Use another computer' }).dataset.variant).toBe('link')
  })

  it('copies what a bug report needs: what failed, the shell\'s error and where the log is', async () => {
    statusPayload = { base_url: '', sidecar_running: false, external: false, backend_starting: true }
    render(<App />)
    await waitFor(() => expect(backendErrorListener).not.toBeNull())
    await act(async () => {
      backendErrorListener?.({ payload: { message: 'Sidecar handshake failed' } })
    })
    // The shell's words stay off the screen; they are for the report.
    expect(screen.queryByText(/Sidecar handshake failed/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Copy details' }))

    await waitFor(() => expect(writeClipboardMock).toHaveBeenCalledTimes(1))
    const copied = String((writeClipboardMock.mock.calls[0] as unknown[])[0])
    expect(copied).toContain("OpenAgentd couldn't start on this computer.")
    expect(copied).toContain('Error: Sidecar handshake failed')
    expect(copied).toContain('Log: /tmp/openagentd/backend.log')
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('shows the details when clipboard access fails, so they can be selected', async () => {
    clipboardError = new Error('clipboard denied')
    statusPayload = { base_url: '', sidecar_running: false, external: false, backend_failed: true }
    render(<App />)
    await waitFor(() => expect(screen.getByText("OpenAgentd couldn't start on this computer.")).toBeTruthy())

    fireEvent.click(screen.getByRole('button', { name: 'Copy details' }))

    await waitFor(() => expect(screen.getByRole('button', { name: "Couldn't copy" })).toBeTruthy())
    expect(screen.getByText(/Log: \/tmp\/openagentd\/backend\.log/)).toBeTruthy()
  })

  it('does not start a duplicate bundled sidecar while startup is in progress', async () => {
    const timers = fakeTimeouts()
    statusPayload = {
      base_url: '',
      sidecar_running: false,
      backend_starting: true,
      external: false,
      supports_bundled: true,
    }
    render(<App />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { timers.tick(60_000) })

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(invokeMock.mock.calls.some((call) => call[0] === 'app_use_bundled_backend')).toBe(false)
    timers.restore()
  })

  it('restarts a failed bundled sidecar from the recovery screen', async () => {
    const timers = fakeTimeouts()
    statusPayload = {
      base_url: TEST_BACKEND_URL,
      sidecar_running: false,
      external: false,
      supports_bundled: true,
    }
    render(<App />)
    await act(async () => { await Promise.resolve() })
    await act(async () => { timers.tick(60_000) })

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(async () => { await Promise.resolve() })
    expect(invokeMock.mock.calls.some((call) => call[0] === 'app_use_bundled_backend')).toBe(true)
    expect(screen.getByRole('button', { name: 'Restarting…' }).hasAttribute('disabled')).toBe(true)

    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: true, external: false }
    await act(async () => { resolveBundledRestart?.(); await Promise.resolve(); await Promise.resolve() })
    expect(window.__OAD_API_BASE_URL__).toBe(TEST_BACKEND_URL)
    timers.restore()
  })

  it('retries bootstrap and opens server selection from recovery', async () => {
    const timers = fakeTimeouts()
    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: false, external: false }
    render(<App />)
    await act(async () => { await Promise.resolve() })
    expect(invokeMock).toHaveBeenCalled()
    await act(async () => { timers.tick(60_000) })

    fireEvent.click(screen.getByRole('button', { name: 'Use another computer' }))
    expect(screen.getByRole('dialog').textContent).toBe('Server chooser')

    statusPayload = { base_url: TEST_BACKEND_URL, sidecar_running: true, external: false }
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(window.__OAD_API_BASE_URL__).toBe(TEST_BACKEND_URL)
    timers.restore()
  })
})
