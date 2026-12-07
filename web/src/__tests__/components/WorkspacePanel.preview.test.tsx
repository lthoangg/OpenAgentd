/**
 * Review dock web preview tabs: opened by a keyed shell request or the tab
 * bar's Open… → Preview action, kept mounted across tab switches, and closing
 * their listener with the last tab that uses it.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { gitDiffResponse } from '../git-diff-mock'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import { _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import type { DockViewRequest, PreviewTabRequest } from '@/components/WorkspacePanel/dock-tabs'

const WORKSPACE = '/repo/project'
const ORIGIN = 'http://127.0.0.1:52011'

mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'linux', isMacOverlay: false }),
}))
mock.module('framer-motion', () => ({
  motion: {
    aside: ({ children, className, 'aria-label': ariaLabel }: { children: React.ReactNode; className?: string; 'aria-label'?: string }) => (
      <aside className={className} aria-label={ariaLabel}>{children}</aside>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}))

type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith(ORIGIN) ? new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

let keptByAgent = false
let requests: { url: string; method: string; body: Record<string, unknown> | null }[] = []

beforeEach(() => {
  localStorage.clear()
  _resetTerminalStoreForTests()
  useGitPanelStore.setState({ workspaces: {} })
  requests = []
  keptByAgent = false
  usePreviewKeepAliveStore.getState().reset()
  globalThis.fetch = mock(async (input: unknown, raw?: unknown) => {
    const url = String(input)
    const init = raw as RequestInit | undefined
    const method = init?.method ?? 'GET'
    requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.endsWith('/api/preview') && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { url?: string; path?: string }
      const id = body.path ? 'files' : 'dev'
      const path = body.path ? `/${body.path}` : new URL(body.url ?? 'http://localhost:5173').pathname
      return new Response(JSON.stringify({ id, workspace: WORKSPACE, kind: body.path ? 'file' : 'url', target: 'http://localhost:5173', port: 52011, origin: ORIGIN, path, url: `${ORIGIN}${path}`, console_errors: 0 }))
    }
    if (url.includes('/api/preview/') && method === 'DELETE') return keptByAgent ? new Response(JSON.stringify({ kept: true })) : new Response(null, { status: 204 })
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WORKSPACE, truncated: false, files: [] }))
    if (url.includes('/workspace/git-diff')) return gitDiffResponse(url, { workspace: WORKSPACE, is_git_repo: false, diff: '' })
    if (url.includes('/workspace/status')) return new Response(JSON.stringify({ workspace: WORKSPACE }))
    return new Response(JSON.stringify({}), { status: 404 })
  }) as typeof fetch
})
afterEach(cleanup)

async function renderPanel(previewRequest: PreviewTabRequest | null = null) {
  const { WorkspacePanel } = await import('@/components/WorkspacePanel')
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const ui = (request: PreviewTabRequest | null, view: DockViewRequest | null) => (
    <QueryClientProvider client={queryClient}>
      <WorkspacePanel workspace={WORKSPACE} open centerWidth={1400} previewRequest={request} viewRequest={view} />
    </QueryClientProvider>
  )
  let rerender: (node: React.ReactElement) => void = () => {}
  await act(async () => {
    rerender = render(ui(previewRequest, null)).rerender
  })
  return {
    rerender: (request: PreviewTabRequest | null, view: DockViewRequest | null = null) => act(async () => rerender(ui(request, view))),
  }
}

const browserTabs = () => Array.from(document.querySelectorAll('[data-dock-tab]')).filter((node) => node.getAttribute('data-dock-tab')?.startsWith('preview:'))

const posts = () => requests.filter((r) => r.url.endsWith('/api/preview') && r.method === 'POST')

describe('Review dock preview tabs', () => {
  it('opens a preview tab for a shell request and navigates it for a later one', async () => {
    const { rerender } = await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    const tab = await screen.findByRole('button', { name: 'Browser localhost:5173' })
    expect(tab.getAttribute('aria-current')).toBe('true')
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/`))

    await rerender({ target: { kind: 'url', url: 'http://localhost:5173/pricing' }, key: 2 })
    await waitFor(() => expect(posts()).toHaveLength(2))
    expect(screen.getAllByRole('button', { name: 'Browser localhost:5173' })).toHaveLength(1)
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/pricing`))
  })

  it('focuses an open tab without navigating it when asked to', async () => {
    const { rerender } = await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await waitFor(() => expect(posts()).toHaveLength(1))
    await rerender({ target: { kind: 'url', url: 'http://localhost:5173/pricing' }, key: 2, focusOnly: true })
    // Give a navigation the chance to happen: it must not.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(posts()).toHaveLength(1)
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/`)
  })

  it('shows a new page in the one Browser tab, replacing the page it showed', async () => {
    const { rerender } = await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await screen.findByRole('button', { name: 'Browser localhost:5173' })
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/`))

    await rerender({ target: { kind: 'file', path: 'a.html' }, key: 2 })
    await screen.findByRole('button', { name: 'Browser a.html' })
    expect(screen.queryByRole('button', { name: 'Browser localhost:5173' })).toBeNull()
    expect(browserTabs()).toHaveLength(1)
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/a.html`))
    expect(document.querySelectorAll('iframe')).toHaveLength(1)
    // The new page crossfades in at `fast`, kept under reduced motion (DESIGN.md → Motion).
    expect(document.querySelector('iframe')?.closest('[data-browser-page]')?.classList.contains('oa-stage-fade')).toBe(true)
    // The page it replaced no longer needs its listener.
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/api/preview/dev?keep_agent_page=1'))).toBe(true))
  })

  it('keeps the page mounted while another tab is active', async () => {
    const { rerender } = await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBeTruthy())
    const frame = document.querySelector('iframe')
    await rerender(null, { view: 'tasks', key: 1 })
    await waitFor(() => expect(frame?.closest('.hidden')).toBeTruthy())
    // The same node, never re-created.
    expect(document.querySelector('iframe')).toBe(frame)
    fireEvent.click(screen.getByRole('button', { name: 'Browser localhost:5173' }))
    expect(frame?.closest('.hidden')).toBeNull()
    expect(frame?.isConnected).toBe(true)
  })

  it('opens the last dev server from Open… → Preview and closes its listener with the tab', async () => {
    localStorage.setItem(`oa-preview-last-url:${WORKSPACE}`, 'http://localhost:3000/app')
    await renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Open in Review panel' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browser' }))
    await screen.findByRole('button', { name: 'Browser localhost:3000' })
    await waitFor(() => expect(posts()[0]?.body).toEqual({ workspace: WORKSPACE, url: 'http://localhost:3000/app' }))

    fireEvent.click(screen.getByRole('button', { name: 'Close Browser localhost:3000' }))
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/api/preview/dev?keep_agent_page=1'))).toBe(true))
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('closes the tab when Cmd/Ctrl+W is pressed inside the page', async () => {
    await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await screen.findByRole('button', { name: 'Browser localhost:5173' })
    const frame = await waitFor(() => {
      const el = document.querySelector('iframe')
      if (!el?.getAttribute('src')) throw new Error('no preview frame yet')
      return el
    })
    // The page's inspector forwards the key press it swallowed.
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { ns: 'openagentd-preview', v: 1, type: 'shortcut', name: 'close-tab' },
        origin: ORIGIN,
        source: frame.contentWindow,
      }))
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Browser localhost:5173' })).toBeNull())
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/api/preview/dev?keep_agent_page=1'))).toBe(true))
  })

  it('keeps the page the agent still uses when its tab closes: a hidden copy takes over', async () => {
    keptByAgent = true
    usePreviewKeepAliveStore.getState().registerAgent(WORKSPACE, { kind: 'url', url: 'http://localhost:5173/' })
    await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await screen.findByRole('button', { name: 'Browser localhost:5173' })
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Close Browser localhost:5173' }))
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/api/preview/dev?keep_agent_page=1'))).toBe(true))
    await act(async () => {})
    // The server kept the listener, so the agent's entry stays for the hidden copy.
    expect(Object.values(usePreviewKeepAliveStore.getState().agent)).toHaveLength(1)
  })
})
