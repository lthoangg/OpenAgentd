import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useDeepLinkRouter } from '@/hooks/useDeepLinkRouter'
import { saveLastWorkspace } from '@/utils/workspace'
import { serverToken } from '@/lib/server-refs'

const getCurrent = mock(() => Promise.resolve([] as string[]))
const onOpenUrl = mock((_handler: unknown) => Promise.resolve(() => {}))
const navigate = mock(() => Promise.resolve())
const invalidateQueries = mock(() => Promise.resolve())
const pushToast = mock(() => {})
const startNewSession = mock((..._args: unknown[]) => true)
const requestSchedulerOpen = mock((..._args: unknown[]) => {})
const requestComposerPrefill = mock((..._args: unknown[]) => {})
const closeAll = mock(() => {})
const closeSettings = mock(() => {})
let currentWindowLabel = 'main'
/** The server the app is on, as the shell reports it. */
let backendBaseUrl: string | null = null

const realBackend = await import('@/lib/app-backend')
mock.module('@/lib/app-backend', () => ({
  ...realBackend,
  getAppBackendStatus: async () => (backendBaseUrl ? { base_url: backendBaseUrl, external: true, sidecar_running: false, supports_bundled: false, servers: [] } : null),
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
mock.module('@/lib/new-session', () => ({ startNewSession }))
mock.module('@/stores/useUIStore', () => ({
  useUIStore: { getState: () => ({ requestSchedulerOpen, requestComposerPrefill, closeAll }) },
}))
mock.module('@/stores/useSettingsStore', () => ({
  useSettingsStore: { getState: () => ({ closeSettings }) },
}))

function DeepLinkRouter() {
  useDeepLinkRouter()
  return null
}

beforeEach(() => {
  currentWindowLabel = 'main'
  backendBaseUrl = null
  getCurrent.mockReset()
  getCurrent.mockImplementation(() => Promise.resolve([]))
  onOpenUrl.mockReset()
  onOpenUrl.mockImplementation(() => Promise.resolve(() => {}))
  navigate.mockReset()
  invalidateQueries.mockReset()
  pushToast.mockReset()
  startNewSession.mockClear()
  requestSchedulerOpen.mockClear()
  requestComposerPrefill.mockClear()
  closeAll.mockClear()
  closeSettings.mockClear()
  localStorage.clear()
  sessionStorage.clear()
  globalThis.fetch = mock(async () => new Response(null, { status: 200 }))
})

afterEach(() => {
  cleanup()
})

describe('useDeepLinkRouter Tauri deep-link bridge', () => {
  it('processes cold-start URLs, refreshes providers, and reports callback success', async () => {
    getCurrent.mockImplementation(() => Promise.resolve([
      'openagentd://auth/callback?provider=codex&code=cold-code',
      'openagentd://session/cold-session',
    ]))

    render(<DeepLinkRouter />)

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledWith('/api/auth/codex/callback', expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ code: 'cold-code' }),
      }))
      expect(invalidateQueries).toHaveBeenCalledTimes(1)
      expect(navigate).toHaveBeenCalledWith({ href: '/cold-session' })
      expect(pushToast).toHaveBeenCalledWith({ tone: 'success', title: 'Authentication connected' })
    })
    expect(getCurrent).toHaveBeenCalledTimes(1)
    expect(onOpenUrl).toHaveBeenCalledTimes(1)
  })

  it('processes warm URLs and unregisters the plugin listener on unmount', async () => {
    let openUrls: ((urls: string[]) => void) | undefined
    const unlisten = mock(() => {})
    onOpenUrl.mockImplementation(async (handler) => {
      openUrls = handler as (urls: string[]) => void
      return unlisten
    })

    const view = render(<DeepLinkRouter />)
    await waitFor(() => expect(openUrls).toBeDefined())

    await act(async () => openUrls?.(['openagentd://session/warm-session']))
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/warm-session' }))

    view.unmount()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it('reports callback failure without refreshing providers', async () => {
    let openUrls: ((urls: string[]) => void) | undefined
    onOpenUrl.mockImplementation(async (handler) => {
      openUrls = handler as (urls: string[]) => void
      return () => {}
    })
    globalThis.fetch = mock(async () => new Response(null, { status: 400 }))

    render(<DeepLinkRouter />)
    await waitFor(() => expect(openUrls).toBeDefined())

    await act(async () => openUrls?.(['openagentd://auth/callback?provider=codex&code=bad-code']))
    await waitFor(() => {
      expect(pushToast).toHaveBeenCalledWith({ tone: 'error', title: "Couldn't sign in" })
    })
    expect(invalidateQueries).not.toHaveBeenCalled()
  })

  it('does not exchange the same OAuth callback twice across cold and warm delivery', async () => {
    const callbackUrl = 'openagentd://auth/callback?provider=codex&code=one-use-code'
    let openUrls: ((urls: string[]) => void) | undefined
    getCurrent.mockImplementation(() => Promise.resolve([callbackUrl]))
    onOpenUrl.mockImplementation(async (handler) => {
      openUrls = handler as (urls: string[]) => void
      return () => {}
    })

    render(<DeepLinkRouter />)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1))

    await act(async () => openUrls?.([callbackUrl]))
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('leaves deep-link ownership to the main window', async () => {
    currentWindowLabel = 'main-1'

    render(<DeepLinkRouter />)

    await waitFor(() => expect(onOpenUrl).not.toHaveBeenCalled())
    expect(getCurrent).not.toHaveBeenCalled()
  })

  it('starts a new session in the folder a widget names', async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://new?workspace=%2Fsrv%2Frepo']))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(1))
    expect(startNewSession.mock.calls[0][0]).toMatchObject({ workspace: '/srv/repo', navigate })
  })

  it('starts a new session in the last folder when the link names none', async () => {
    saveLastWorkspace('/srv/last')
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://new']))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(1))
    expect(startNewSession.mock.calls[0][0]).toMatchObject({ workspace: '/srv/last' })
  })

  it('opens the app when a new-session link has no folder to start in', async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://new']))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/' }))
    expect(startNewSession).not.toHaveBeenCalled()
  })

  it('asks the session view to open the scheduler on the linked task', async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://scheduler?task=task-7']))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(requestSchedulerOpen).toHaveBeenCalledWith('task-7'))
    expect(navigate).not.toHaveBeenCalled()
  })

  // A widget's folder and task are the ones on the server it synced from.
  it('uses the folder and task a widget names when it names the server in use', async () => {
    backendBaseUrl = 'http://192.168.1.20:4082'
    const token = serverToken({ baseUrl: 'http://192.168.1.20:4082' })
    getCurrent.mockImplementation(() => Promise.resolve([
      `openagentd://new?workspace=%2Fsrv%2Frepo&srv=${token}`,
      `openagentd://scheduler?task=task-7&srv=${token}`,
    ]))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(1))
    expect(startNewSession.mock.calls[0][0]).toMatchObject({ workspace: '/srv/repo' })
    await waitFor(() => expect(requestSchedulerOpen).toHaveBeenCalledWith('task-7'))
  })

  // That folder's path and that task's id mean nothing on another server.
  it('starts in the last folder and opens the whole scheduler when a widget names another server', async () => {
    backendBaseUrl = 'http://192.168.1.30:4082'
    saveLastWorkspace('/srv/last')
    const token = serverToken({ baseUrl: 'http://192.168.1.20:4082' })
    getCurrent.mockImplementation(() => Promise.resolve([
      `openagentd://new?workspace=%2Fsrv%2Frepo&srv=${token}`,
      `openagentd://scheduler?task=task-7&srv=${token}`,
    ]))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(1))
    expect(startNewSession.mock.calls[0][0]).toMatchObject({ workspace: '/srv/last' })
    await waitFor(() => expect(requestSchedulerOpen).toHaveBeenCalledWith(null))
  })

  it('queues a link prompt for the new draft before starting it, without sending', async () => {
    const order: string[] = []
    requestComposerPrefill.mockImplementation(() => { order.push('prefill') })
    startNewSession.mockImplementation(() => { order.push('start'); return true })
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://new?workspace=%2Fsrv%2Frepo&prompt=fix%20the%20build']))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(1))
    expect(requestComposerPrefill).toHaveBeenCalledWith('/srv/repo', 'fix the build')
    expect(order).toEqual(['prefill', 'start'])
    // Usage, the scheduler or Settings would cover the draft.
    expect(closeAll).toHaveBeenCalledTimes(1)
    expect(closeSettings).toHaveBeenCalledTimes(1)
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('drops a link prompt when there is no folder to start a draft in', async () => {
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://new?prompt=hello']))

    render(<DeepLinkRouter />)

    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ href: '/' }))
    expect(requestComposerPrefill).not.toHaveBeenCalled()
  })

  it('opens Settings and telemetry through their app pages', async () => {
    getCurrent.mockImplementation(() => Promise.resolve([
      'openagentd://settings/models',
      'openagentd://settings',
      'openagentd://telemetry?days=30&traceId=abc&session=s1',
    ]))

    render(<DeepLinkRouter />)

    await waitFor(() => {
      expect(navigate).toHaveBeenCalledWith({ href: '/settings/models' })
      expect(navigate).toHaveBeenCalledWith({ href: '/settings' })
      expect(navigate).toHaveBeenCalledWith({ href: '/telemetry?days=30&traceId=abc&session=s1' })
    })
  })

  it('runs a link the plugin replays after a reload once, but a new tap on it again', async () => {
    let openUrls: ((urls: string[]) => void) | undefined
    getCurrent.mockImplementation(() => Promise.resolve(['openagentd://new?workspace=%2Fsrv%2Frepo']))
    onOpenUrl.mockImplementation(async (handler) => {
      openUrls = handler as (urls: string[]) => void
      return () => {}
    })
    const first = render(<DeepLinkRouter />)
    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(1))
    first.unmount()

    // The page reloaded (a server switch, or iOS ended it): getCurrent()
    // still reports the link that launched the app.
    render(<DeepLinkRouter />)
    await waitFor(() => expect(openUrls).toBeDefined())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(startNewSession).toHaveBeenCalledTimes(1)

    // Tapping the widget again is a new request.
    await act(async () => openUrls?.(['openagentd://new?workspace=%2Fsrv%2Frepo']))
    await waitFor(() => expect(startNewSession).toHaveBeenCalledTimes(2))
  })
})

export {}
