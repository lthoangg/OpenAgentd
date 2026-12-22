import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useDeepLinkRouter } from '@/hooks/useDeepLinkRouter'

// The desktop shell routes every link to one window and delivers it once as
// `desktop-deep-link` (desktop/src-tauri/src/deep_links.rs). These tests run
// the hook on that path: a Tauri window that is not the phone app.

const getCurrent = mock(() => Promise.resolve([] as string[]))
const onOpenUrl = mock((_handler: unknown) => Promise.resolve(() => {}))
const navigate = mock(() => Promise.resolve())
const invalidateQueries = mock(() => Promise.resolve())
const pushToast = mock(() => {})
let currentWindowLabel = 'main-2'
type DeliverHandler = (event: { payload: { id: string; urls: string[] } }) => void
let deliver: DeliverHandler | undefined
const listen = mock((_event: unknown, _handler: unknown) => Promise.resolve(() => {}))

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
mock.module('@tanstack/react-router', () => ({ useRouter: () => ({ navigate }) }))
mock.module('@/lib/query-client', () => ({ queryClient: { invalidateQueries } }))
mock.module('@/stores/useToastStore', () => ({
  useToastStore: { getState: () => ({ push: pushToast }) },
}))
mock.module('@/lib/new-session', () => ({ startNewSession: mock(() => true) }))
mock.module('@/stores/useUIStore', () => ({
  useUIStore: { getState: () => ({ requestSchedulerOpen: mock(() => {}), requestComposerPrefill: mock(() => {}), closeAll: mock(() => {}) }) },
}))
mock.module('@/stores/useSettingsStore', () => ({
  useSettingsStore: { getState: () => ({ closeSettings: mock(() => {}) }) },
}))

function DeepLinkRouter() {
  useDeepLinkRouter()
  return null
}

beforeEach(() => {
  currentWindowLabel = 'main-2'
  deliver = undefined
  getCurrent.mockReset()
  getCurrent.mockImplementation(() => Promise.resolve([]))
  onOpenUrl.mockReset()
  onOpenUrl.mockImplementation(() => Promise.resolve(() => {}))
  listen.mockReset()
  listen.mockImplementation(async (_event: unknown, handler: unknown) => {
    deliver = handler as DeliverHandler
    return () => {}
  })
  navigate.mockReset()
  navigate.mockImplementation(() => Promise.resolve())
  invalidateQueries.mockReset()
  pushToast.mockReset()
  localStorage.clear()
  sessionStorage.clear()
  globalThis.fetch = mock(async () => new Response(null, { status: 200 }))
})

afterEach(() => cleanup())

describe('useDeepLinkRouter on the desktop shell', () => {
  it('opens a routed link in this window even when it is not the main one', async () => {
    render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())

    act(() => deliver?.({ payload: { id: '101', urls: ['openagentd://session/abc'] } }))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/abc' }))
  })

  it("never reads the plugin's kept URL: an old link cannot run again in a new window", async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://session/old']))
    render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(getCurrent).not.toHaveBeenCalled()
    expect(onOpenUrl).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('runs a repeated delivery of the same link once', async () => {
    render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())

    act(() => {
      deliver?.({ payload: { id: '102', urls: ['openagentd://session/repeat'] } })
      deliver?.({ payload: { id: '102', urls: ['openagentd://session/repeat'] } })
      deliver?.({ payload: { id: '102', urls: ['openagentd://session/repeat'] } })
    })
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
    expect(navigate).toHaveBeenCalledWith({ href: '/repeat' })
  })

  it('runs a later link again, and a remount of the page does not repeat a run one', async () => {
    const first = render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())

    act(() => deliver?.({ payload: { id: '103', urls: ['openagentd://session/once'] } }))
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1))
    first.unmount()

    // The page reloaded or the hook remounted: the same delivery must not
    // run again, a new one must.
    render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())
    act(() => {
      deliver?.({ payload: { id: '103', urls: ['openagentd://session/once'] } })
      deliver?.({ payload: { id: '104', urls: ['openagentd://session/again'] } })
    })
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(2))
    expect(navigate).toHaveBeenNthCalledWith(2, { href: '/again' })
  })

  it('exchanges a routed sign-in callback once, however often it is delivered', async () => {
    render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())

    const callback = { id: '105', urls: ['openagentd://auth/callback?provider=codex&code=one-use'] }
    act(() => {
      deliver?.({ payload: callback })
      deliver?.({ payload: callback })
    })
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1))
    expect(globalThis.fetch).toHaveBeenCalledWith('/api/auth/codex/callback', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ code: 'one-use' }),
    }))
    expect(pushToast).toHaveBeenCalledWith({ tone: 'success', title: 'Authentication connected' })
  })

  it('leaves a connector sign-in to its own handler', async () => {
    render(<DeepLinkRouter />)
    await waitFor(() => expect(deliver).toBeDefined())

    act(() => deliver?.({ payload: { id: '106', urls: ['openagentd://mcp-oauth?code=c1&state=s1'] } }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // The OAuth-done module takes it from here; nothing navigates.
    expect(navigate).not.toHaveBeenCalled()
  })
})

export {}
