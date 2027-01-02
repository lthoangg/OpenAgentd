import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, waitFor } from '@testing-library/react'

import { PreviewKeepAlive } from '@/components/Preview/PreviewKeepAlive'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'

let isMobile = false
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => isMobile, MOBILE_QUERY: '(max-width: 767px)' }))

const WS = '/Users/me/project'
const ORIGIN = 'http://127.0.0.1:52011'
const TARGET = { kind: 'url', url: 'http://localhost:5173/pricing' } as const

const originalFetch = globalThis.fetch
let listCalls = 0
let openCalls = 0
let previews: Record<string, unknown>[] = []

/** A row of the server's list: a page the agent holds. */
const agentRow = (over: Record<string, unknown> = {}) => ({
  id: 'p1', workspace: WS, audience: 'agent', kind: 'url', target: 'http://localhost:5173', port: 52011,
  origin: ORIGIN, path: '/pricing', url: `${ORIGIN}/pricing`, console_errors: 0, agent_page: TARGET, ...over,
})

type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith('http://127.0.0.1:') ? new Response('<!doctype html><html><body></body></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

beforeEach(() => {
  isMobile = false
  listCalls = 0
  openCalls = 0
  previews = []
  usePreviewKeepAliveStore.getState().reset()
  globalThis.fetch = mock(async (_input: unknown, init?: unknown) => {
    if (((init as RequestInit | undefined)?.method ?? 'GET') === 'GET') {
      listCalls += 1
      return new Response(JSON.stringify({ previews }))
    }
    openCalls += 1
    return new Response(JSON.stringify(agentRow({ audience: undefined })))
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

const frames = () => Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-preview-keep-alive]'))
/** The server says its list changed, and the app reads it again. */
async function serverLists(rows: Record<string, unknown>[]) {
  previews = rows
  const before = listCalls
  act(() => usePreviewKeepAliveStore.getState().serverPagesChanged())
  await waitFor(() => expect(listCalls).toBe(before + 1))
  await act(async () => {})
}

describe('PreviewKeepAlive', () => {
  it('renders nothing while the agent holds no page, whatever the human has open', async () => {
    previews = [agentRow({ audience: 'human', agent_page: null })]
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(listCalls).toBe(1))
    await act(async () => {})
    expect(frames()).toHaveLength(0)
  })

  it("frames the agent's page off-screen, as a real but inert page", async () => {
    previews = [agentRow()]
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(frames()).toHaveLength(1))
    const frame = frames()[0]
    expect(frame.getAttribute('src')).toBe(`${ORIGIN}/pricing`)
    expect(openCalls).toBe(0)
    // In the app document itself, not nested in another frame.
    expect(frame.ownerDocument).toBe(document)
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads')
    expect(frame.getAttribute('aria-hidden')).toBe('true')
    expect(frame.getAttribute('tabindex')).toBe('-1')
    expect(frame.title).toContain('http://localhost:5173/pricing')
    // Laid out at full size but transparent, with one pixel column still on
    // screen: WebKit throttles a fully off-screen frame's timers (~40×), and
    // the page's script skips display:none / visibility:hidden.
    expect(frame.style.position).toBe('fixed')
    expect(frame.style.left).toBe('-1279px')
    expect(frame.style.width).toBe('1280px')
    expect(frame.style.height).toBe('800px')
    expect(frame.style.opacity).toBe('0')
    expect(frame.style.pointerEvents).toBe('none')
    expect(frame.style.display).not.toBe('none')
    expect(frame.style.visibility).not.toBe('hidden')
  })

  it('hands focus back when the hidden page takes it (an agent fill), so typing stays in the app', async () => {
    const input = document.createElement('textarea')
    document.body.appendChild(input)
    try {
      previews = [agentRow()]
      render(<PreviewKeepAlive />)
      await waitFor(() => expect(frames()).toHaveLength(1))
      input.focus()
      expect(document.activeElement).toBe(input)
      frames()[0].focus()
      await waitFor(() => expect(document.activeElement).toBe(input))
    } finally {
      input.remove()
    }
  })

  it('hands focus back from a page that takes it the moment it is added', async () => {
    const input = document.createElement('textarea')
    document.body.appendChild(input)
    const observer = new MutationObserver(() => frames()[0]?.focus())
    try {
      input.focus()
      observer.observe(document.body, { childList: true, subtree: true })
      previews = [agentRow()]
      render(<PreviewKeepAlive />)
      await waitFor(() => expect(frames()).toHaveLength(1))
      await waitFor(() => expect(document.activeElement).toBe(input))
    } finally {
      observer.disconnect()
      input.remove()
    }
  })

  it('follows the server: a page opens when listed and goes when it no longer is', async () => {
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(listCalls).toBe(1))
    await serverLists([agentRow()])
    expect(frames()).toHaveLength(1)
    await serverLists([agentRow({ agent_page: null })])
    expect(frames()).toHaveLength(0)
  })

  it('resizes the loaded page for another device, and leaves moving it to the agent', async () => {
    previews = [agentRow()]
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(frames()).toHaveLength(1))
    const frame = frames()[0]
    await serverLists([agentRow({ path: '/login', url: `${ORIGIN}/login`, agent_page: { kind: 'url', url: 'http://localhost:5173/login', device: 'phone' } })])
    expect(frames()[0]).toBe(frame)
    expect(frame.style.width).toBe('390px')
    expect(frame.getAttribute('src')).toBe(`${ORIGIN}/pricing`)
  })

  it('loads a page anew when the server says it stopped answering', async () => {
    previews = [agentRow({ agent_load: 1 })]
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(frames()).toHaveLength(1))
    const frame = frames()[0]
    await serverLists([agentRow({ agent_load: 2 })])
    expect(frames()).toHaveLength(1)
    expect(frames()[0]).not.toBe(frame)
  })

  it('keeps its own copy of a page the human has open too', async () => {
    previews = [agentRow()]
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(frames()).toHaveLength(1))
    act(() => usePreviewKeepAliveStore.getState().setShown('tab', 'human-page'))
    expect(frames()).toHaveLength(1)
  })

  it('with an older server, whose agent shares the tab, loads a copy only while no tab shows the page', async () => {
    previews = [agentRow({ audience: undefined, path: '/', url: `${ORIGIN}/` })]
    render(<PreviewKeepAlive />)
    await waitFor(() => expect(frames()).toHaveLength(1))
    expect(frames()[0].getAttribute('src')).toBe(`${ORIGIN}/pricing`)
    act(() => usePreviewKeepAliveStore.getState().setShown('tab', 'p1'))
    expect(frames()).toHaveLength(0)
    act(() => usePreviewKeepAliveStore.getState().setShown('tab', null))
    expect(frames()).toHaveLength(1)
  })

  it('is off on a phone', async () => {
    isMobile = true
    previews = [agentRow()]
    render(<PreviewKeepAlive />)
    await act(async () => {})
    expect(frames()).toHaveLength(0)
    expect(listCalls).toBe(0)
  })

  it('is off where previews cannot work (a browser on another device)', async () => {
    ;(window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__ = 'https://oad.example.com/api'
    try {
      previews = [agentRow()]
      render(<PreviewKeepAlive />)
      await act(async () => {})
      expect(listCalls).toBe(0)
    } finally {
      delete (window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__
    }
  })
})
