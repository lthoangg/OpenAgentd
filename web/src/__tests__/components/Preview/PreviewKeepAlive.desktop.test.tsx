/**
 * In the desktop app on its own server, the shell loads the agent's pages
 * in windows macOS never pauses, so an app window frames none itself: it
 * only tells the shell which pages its Preview tabs show while it is in
 * sight, since those tabs answer the agent. On a saved server the window
 * frames them as a browser does.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'

import { previewListenerKey } from '@/stores/usePreviewKeepAliveStore'
import { useFakeTimers } from '../../fake-timers'

const WS = '/Users/me/project'
const ORIGIN = 'http://127.0.0.1:52011'
const TARGET = { kind: 'url', url: 'http://localhost:5173/pricing' } as const
const KEY = previewListenerKey(WS, TARGET)

const realShell = await import('@/lib/desktop-shell')
mock.module('@/lib/desktop-shell', () => ({ ...realShell, isDesktopShell: () => true }))

let mode: 'bundled' | 'external' = 'bundled'
let shownReports: string[][] = []
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args?: { previewIds?: string[] }) => {
    if (command === 'app_backend_status') {
      return { base_url: 'http://127.0.0.1:8000', mode, external: mode === 'external', sidecar_running: true, supports_bundled: true, servers: [] }
    }
    if (command === 'agent_pages_shown') shownReports.push(args?.previewIds ?? [])
    return null
  },
}))

const { PreviewKeepAlive } = await import('@/components/Preview/PreviewKeepAlive')
const { usePreviewKeepAliveStore } = await import('@/stores/usePreviewKeepAliveStore')
const { queryClient } = await import('@/lib/query-client')

const originalFetch = globalThis.fetch
let openCalls = 0
let hidden = false

type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith(ORIGIN) ? new Response('<!doctype html><html><body></body></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

beforeEach(() => {
  mode = 'bundled'
  shownReports = []
  openCalls = 0
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  usePreviewKeepAliveStore.getState().reset()
  // The app's own client: the status of one test must not answer the next.
  queryClient.clear()
  globalThis.fetch = mock(async (input: unknown, init?: unknown) => {
    if (String(input).endsWith('/api/preview') && ((init as RequestInit | undefined)?.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ previews: [] }))
    }
    if (String(input).endsWith('/api/preview')) {
      openCalls += 1
      return new Response(JSON.stringify({ id: 'p1', workspace: WS, kind: 'url', target: 'http://localhost:5173', port: 52011, origin: ORIGIN, path: '/pricing', url: `${ORIGIN}/pricing`, console_errors: 0 }))
    }
    return new Response(null, { status: 404 })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

const frames = () => Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-preview-keep-alive]'))

/** As App.tsx mounts it: beside the router, with no QueryClientProvider around it. */
function renderKeepAlive() {
  return render(<PreviewKeepAlive />)
}

/** Past the hidden frame's 1.5 s start delay, then the open's fetch settles. */
async function pastStartDelay(change: () => void) {
  const timers = useFakeTimers()
  try {
    act(change)
    act(() => timers.tick(1800))
  } finally {
    timers.restore()
  }
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

describe('PreviewKeepAlive in the desktop app', () => {
  it('frames nothing on the built-in server: the shell loads the pages', async () => {
    renderKeepAlive()
    await waitFor(() => expect(shownReports.length).toBeGreaterThan(0))
    await pastStartDelay(() => usePreviewKeepAliveStore.getState().registerAgent(WS, TARGET))
    expect(frames()).toHaveLength(0)
    expect(openCalls).toBe(0)
  })

  it('tells the shell which pages its Preview tabs show, and none while the window is out of sight', async () => {
    renderKeepAlive()
    await waitFor(() => expect(shownReports.at(-1)).toEqual([]))
    act(() => usePreviewKeepAliveStore.getState().showTab('tab-1', KEY, 'p1'))
    await waitFor(() => expect(shownReports.at(-1)).toEqual(['p1']))
    // Minimized: the tab's page is paused, so the shell's copy answers.
    act(() => {
      hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(shownReports.at(-1)).toEqual([]))
    act(() => {
      hidden = false
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitFor(() => expect(shownReports.at(-1)).toEqual(['p1']))
    act(() => usePreviewKeepAliveStore.getState().hideTab('tab-1'))
    await waitFor(() => expect(shownReports.at(-1)).toEqual([]))
  })

  it('frames the pages itself on a saved server, as a browser does', async () => {
    mode = 'external'
    renderKeepAlive()
    // The status arrives first; then the frame opens after its start delay.
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    await pastStartDelay(() => usePreviewKeepAliveStore.getState().registerAgent(WS, TARGET))
    await waitFor(() => expect(frames()).toHaveLength(1))
    expect(shownReports).toEqual([])
  })
})
