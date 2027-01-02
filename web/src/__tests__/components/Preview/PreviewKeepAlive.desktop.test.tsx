/**
 * In the desktop app on its own server, the shell loads the agent's pages
 * in windows macOS never pauses, so an app window frames none itself. On a
 * saved server the window frames them as a browser does.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'

const WS = '/Users/me/project'
const ORIGIN = 'http://127.0.0.1:52011'
const TARGET = { kind: 'url', url: 'http://localhost:5173/pricing' } as const

const realShell = await import('@/lib/desktop-shell')
mock.module('@/lib/desktop-shell', () => ({ ...realShell, isDesktopShell: () => true }))

let mode: 'bundled' | 'external' = 'bundled'
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string) => {
    if (command === 'app_backend_status') {
      return { base_url: 'http://127.0.0.1:8000', mode, external: mode === 'external', sidecar_running: true, supports_bundled: true, servers: [] }
    }
    return null
  },
}))

const { PreviewKeepAlive } = await import('@/components/Preview/PreviewKeepAlive')
const { usePreviewKeepAliveStore } = await import('@/stores/usePreviewKeepAliveStore')
const { queryClient } = await import('@/lib/query-client')

const originalFetch = globalThis.fetch
let listCalls = 0

type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith(ORIGIN) ? new Response('<!doctype html><html><body></body></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

beforeEach(() => {
  mode = 'bundled'
  listCalls = 0
  usePreviewKeepAliveStore.getState().reset()
  // The app's own client: the status of one test must not answer the next.
  queryClient.clear()
  globalThis.fetch = mock(async () => {
    listCalls += 1
    return new Response(JSON.stringify({ previews: [{ id: 'p1', workspace: WS, audience: 'agent', kind: 'url', target: 'http://localhost:5173', port: 52011, origin: ORIGIN, path: '/pricing', url: `${ORIGIN}/pricing`, console_errors: 0, agent_page: TARGET }] }))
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

describe('PreviewKeepAlive in the desktop app', () => {
  it('frames nothing on the built-in server: the shell loads the pages', async () => {
    renderKeepAlive()
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))
    expect(frames()).toHaveLength(0)
    expect(listCalls).toBe(0)
  })

  it('frames the pages itself on a saved server, as a browser does', async () => {
    mode = 'external'
    renderKeepAlive()
    await waitFor(() => expect(frames()).toHaveLength(1))
  })
})
