import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useConnectLink } from '@/hooks/useConnectLink'
import { buildConnectLink } from '@/lib/links/connect-link'

// The desktop shell routes every link to one window and delivers it once as
// `desktop-deep-link` (desktop/src-tauri/src/deep_links.rs); a connect link
// works in a window that is not `main`, with no `getCurrent()` replay.

const getCurrent = mock(() => Promise.resolve([] as string[] | null))
const onOpenUrl = mock((_handler: unknown) => Promise.resolve(() => {}))
let currentWindowLabel = 'main-2'
type DeliverHandler = (event: { payload: { id: string; urls: string[] } }) => void
let deliver: DeliverHandler | undefined
const listen = mock((_event: unknown, _handler: unknown) => Promise.resolve(() => {}))
let online = new Set<string>()

mock.module('@/hooks/use-platform', () => ({
  getPlatform: () => ({ isTauri: true, os: 'macos', isMacOverlay: false, isFullscreen: false }),
}))
mock.module('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ label: currentWindowLabel, listen }),
}))
mock.module('@tauri-apps/plugin-deep-link', () => ({ getCurrent, onOpenUrl }))
mock.module('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: currentWindowLabel }),
}))
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command !== 'app_backend_status') throw new Error(`unexpected command ${command}`)
    return { base_url: '', external: true, sidecar_running: false, supports_bundled: false, servers: [] }
  },
}))

const KEY = 'generated-key-0123456789abcdef' // gitleaks:allow (synthetic)
let latest: ReturnType<typeof useConnectLink> | null = null
/** The hook state of the reloaded-page module, set by `FreshProbe`. */
let freshRequest: ReturnType<typeof useConnectLink> | null = null

function Probe() {
  latest = useConnectLink()
  return null
}

beforeEach(() => {
  latest = null
  freshRequest = null
  currentWindowLabel = 'main-2'
  deliver = undefined
  online = new Set()
  getCurrent.mockReset()
  getCurrent.mockImplementation(() => Promise.resolve([]))
  onOpenUrl.mockReset()
  onOpenUrl.mockImplementation(() => Promise.resolve(() => {}))
  listen.mockReset()
  listen.mockImplementation(async (_event: unknown, handler: unknown) => {
    deliver = handler as DeliverHandler
    return () => {}
  })
  window.sessionStorage.clear()
  window.localStorage.clear()
  globalThis.fetch = mock(async (input: unknown) => {
    const origin = new URL(String(input)).origin
    return new Response(null, { status: online.has(origin) ? 200 : 503 })
  }) as unknown as typeof fetch
})

afterEach(() => cleanup())

describe('useConnectLink on the desktop shell', () => {
  it('turns a routed connect link into a request in a window that is not main', async () => {
    online.add('http://192.168.1.20:4082')
    render(<Probe />)
    await waitFor(() => expect(deliver).toBeDefined())

    act(() => deliver?.({ payload: { id: '201', urls: [buildConnectLink({ urls: ['http://192.168.1.20:4082'], key: KEY })] } }))
    await waitFor(() => expect(latest?.request).toEqual({ baseUrl: 'http://192.168.1.20:4082', accessKey: KEY }))
    expect(getCurrent).not.toHaveBeenCalled()
    expect(onOpenUrl).not.toHaveBeenCalled()
  })

  it('shows the dialog once per delivery, however often the shell repeats it', async () => {
    online.add('http://192.168.1.20:4082')
    render(<Probe />)
    await waitFor(() => expect(deliver).toBeDefined())

    const delivery = { payload: { id: '202', urls: [buildConnectLink({ urls: ['http://192.168.1.20:4082'], key: KEY })] } }
    act(() => {
      deliver?.(delivery)
      deliver?.(delivery)
    })
    await waitFor(() => expect(latest?.request).not.toBeNull())
    act(() => latest?.clear())
    expect(latest?.request).toBeNull()
    // A repeat of the delivery the page already ran does not reopen it.
    act(() => deliver?.(delivery))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(latest?.request).toBeNull()

    // A new delivery is a new scan.
    act(() => deliver?.({ payload: { id: '203', urls: [buildConnectLink({ urls: ['http://192.168.1.20:4082'], key: KEY })] } }))
    await waitFor(() => expect(latest?.request).not.toBeNull())
  })

  it('does not run the same delivery again after a page reload, but runs a new one', async () => {
    online.add('http://192.168.1.20:4082')
    render(<Probe />)
    await waitFor(() => expect(deliver).toBeDefined())
    const firstDeliver = deliver

    const link = buildConnectLink({ urls: ['http://192.168.1.20:4082'], key: KEY })
    act(() => deliver?.({ payload: { id: '204', urls: [link] } }))
    await waitFor(() => expect(latest?.request).not.toBeNull())

    // A reload inside the shell's repeat window: a fresh module — fresh
    // in-memory state — with the same sessionStorage.
    const reloaded = (await import(`@/hooks/useConnectLink?reload=${Date.now()}`)) as typeof import('@/hooks/useConnectLink')
    function FreshProbe() {
      freshRequest = reloaded.useConnectLink()
      return null
    }
    render(<FreshProbe />)
    await waitFor(() => expect(deliver).not.toBe(firstDeliver))

    // The delivery the page already ran must not run again.
    act(() => deliver?.({ payload: { id: '204', urls: [link] } }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(freshRequest?.request).toBeNull()

    // A new delivery is a new scan, even for the same link.
    act(() => deliver?.({ payload: { id: '205', urls: [link] } }))
    await waitFor(() => expect(freshRequest?.request).not.toBeNull())
  })
})

export {}
