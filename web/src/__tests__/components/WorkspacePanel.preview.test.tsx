/**
 * Review dock web preview tabs: opened by a keyed shell request or the tab
 * bar's Open… → Preview action, kept mounted across tab switches, and closing
 * their listener with the last tab that uses it.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { linuxBrowserPlatform } from '@/__tests__/helpers/comp-nz/module-stubs'
import { gitDiffResponse } from '../git-diff-mock'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useFileRevealStore } from '@/stores/useFileRevealStore'
import { useGitPanelStore } from '@/stores/useGitPanelStore'
import { _resetTerminalStoreForTests } from '@/stores/useTerminalStore'
import type { DockViewRequest, PreviewTabRequest } from '@/components/WorkspacePanel/dock-tabs'

const WORKSPACE = '/repo/project'
const ORIGIN = 'http://127.0.0.1:52011'

mock.module('@/hooks/useReducedMotion', () => ({ useReducedMotion: () => false }))
mock.module('@/hooks/use-platform', linuxBrowserPlatform)

type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith(ORIGIN) ? new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

const entry = (path: string) => ({ path, name: path, size: 1, mtime: 1, mime: 'text/html' })
let listed: string[] = []
let requests: { url: string; method: string; body: Record<string, unknown> | null }[] = []

beforeEach(() => {
  localStorage.clear()
  _resetTerminalStoreForTests()
  useGitPanelStore.setState({ workspaces: {} })
  requests = []
  listed = ['a.html', 'b.html']
  globalThis.fetch = mock(async (input: unknown, raw?: unknown) => {
    const url = String(input)
    const init = raw as RequestInit | undefined
    const method = init?.method ?? 'GET'
    requests.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
    if (url.endsWith('/api/preview?for=human') && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as { url?: string; path?: string }
      const id = body.path ? 'files' : body.url?.includes(':3000') ? 'app' : 'dev'
      const path = body.path ? `/${body.path}` : new URL(body.url ?? 'http://localhost:5173').pathname
      return new Response(JSON.stringify({ id, workspace: WORKSPACE, kind: body.path ? 'file' : 'url', target: 'http://localhost:5173', port: 52011, origin: ORIGIN, path, url: `${ORIGIN}${path}`, console_errors: 0 }))
    }
    if (url.includes('/api/preview/') && method === 'DELETE') return new Response(null, { status: 204 })
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WORKSPACE, truncated: false, files: listed.map(entry) }))
    if (url.includes('/workspace/files/read')) return new Response('<h1>Hello</h1>\n')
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

/** The frames on screen, by address. */
const framesShown = () => Array.from(document.querySelectorAll('iframe')).filter((frame) => !frame.closest('.hidden')).map((frame) => frame.getAttribute('src'))
const closed = (id: string) => requests.filter((r) => r.method === 'DELETE' && r.url.includes(`/api/preview/${id}?`))

const posts = () => requests.filter((r) => r.url.endsWith('/api/preview?for=human') && r.method === 'POST')

describe('Review dock preview tabs', () => {
  it('opens a preview tab for a shell request and navigates it for a later one', async () => {
    const { rerender } = await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    const tab = await screen.findByRole('button', { name: 'Preview localhost:5173' })
    expect(tab.getAttribute('aria-current')).toBe('true')
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/`))

    await rerender({ target: { kind: 'url', url: 'http://localhost:5173/pricing' }, key: 2 })
    await waitFor(() => expect(posts()).toHaveLength(2))
    expect(screen.getAllByRole('button', { name: 'Preview localhost:5173' })).toHaveLength(1)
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

  it('shows a new page in the one Preview tab, replacing the page it showed', async () => {
    const { rerender } = await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await screen.findByRole('button', { name: 'Preview localhost:5173' })
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/`))

    await rerender({ target: { kind: 'url', url: 'http://localhost:3000/app' }, key: 2 })
    await screen.findByRole('button', { name: 'Preview localhost:3000' })
    expect(screen.queryByRole('button', { name: 'Preview localhost:5173' })).toBeNull()
    expect(browserTabs()).toHaveLength(1)
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/app`))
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
    await rerender(null, { view: 'schedule', key: 1 })
    await waitFor(() => expect(frame?.closest('.hidden')).toBeTruthy())
    // The same node, never re-created.
    expect(document.querySelector('iframe')).toBe(frame)
    fireEvent.click(screen.getByRole('button', { name: 'Preview localhost:5173' }))
    expect(frame?.closest('.hidden')).toBeNull()
    expect(frame?.isConnected).toBe(true)
  })

  it('opens the last page from Open… → Preview and closes its listener with the tab', async () => {
    localStorage.setItem(`oa-preview-recent-urls:${WORKSPACE}`, JSON.stringify(['http://localhost:3000/app']))
    await renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Open in canvas' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Preview' }))
    await screen.findByRole('button', { name: 'Preview localhost:3000' })
    await waitFor(() => expect(posts()[0]?.body).toEqual({ workspace: WORKSPACE, url: 'http://localhost:3000/app' }))

    fireEvent.click(screen.getByRole('button', { name: 'Close Preview localhost:3000' }))
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/api/preview/app?keep_agent_page=1'))).toBe(true))
    expect(document.querySelector('iframe')).toBeNull()
  })

  it('closes the tab when Cmd/Ctrl+W is pressed inside the page', async () => {
    await renderPanel({ target: { kind: 'url', url: 'http://localhost:5173/' }, key: 1 })
    await screen.findByRole('button', { name: 'Preview localhost:5173' })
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
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Preview localhost:5173' })).toBeNull())
    await waitFor(() => expect(requests.some((r) => r.method === 'DELETE' && r.url.endsWith('/api/preview/dev?keep_agent_page=1'))).toBe(true))
  })
})

describe('HTML files in the canvas', () => {
  const open = (path: string, key: number): PreviewTabRequest => ({ target: { kind: 'file', path }, key })

  it('opens each page in a file tab of its own, and keeps the one before as it was', async () => {
    const { rerender } = await renderPanel(open('a.html', 1))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/a.html`]))
    const first = document.querySelector('iframe')
    await rerender(open('b.html', 2))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/b.html`]))
    expect(browserTabs()).toHaveLength(0)
    expect(Array.from(document.querySelectorAll('[data-dock-tab]')).map((tab) => tab.getAttribute('data-dock-tab'))).toEqual(expect.arrayContaining(['file:a.html', 'file:b.html']))
    await rerender(open('a.html', 3))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/a.html`]))
    // The same node: its state, scroll and comments are still there.
    expect(first?.isConnected).toBe(true)
    expect(posts()).toHaveLength(2)
  })

  it('lets go of the workspace listener only with the last page on it', async () => {
    const { rerender } = await renderPanel(open('a.html', 1))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/a.html`]))
    await rerender(open('b.html', 2))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/b.html`]))
    fireEvent.click(screen.getByRole('button', { name: 'Close b.html' }))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/a.html`]))
    expect(closed('files')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Close a.html' }))
    await waitFor(() => expect(closed('files')).toHaveLength(1))
  })

  it('goes to the source and back to the same page, and a link to a line goes to the source', async () => {
    const { rerender } = await renderPanel(open('a.html', 1))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/a.html`]))
    const frame = document.querySelector('iframe')
    fireEvent.click(screen.getByRole('radio', { name: 'Source' }))
    await screen.findByRole('button', { name: /select line 1/i })
    expect(framesShown()).toEqual([])
    // The hidden page has a bar of its own too.
    fireEvent.click(screen.getAllByRole('radio', { name: 'Page' }).find((radio) => !radio.closest('.hidden'))!)
    expect(framesShown()).toEqual([`${ORIGIN}/a.html`])
    expect(document.querySelector('iframe')).toBe(frame)

    await act(async () => { useFileRevealStore.getState().reveal('a.html', 1) })
    await screen.findByRole('button', { name: /select line 1/i })
    expect(framesShown()).toEqual([])
    // Asked for as a page again, it shows as one.
    await rerender(open('a.html', 2))
    await waitFor(() => expect(framesShown()).toEqual([`${ORIGIN}/a.html`]))
  })

  it('says a page is gone once its file is deleted', async () => {
    listed = []
    await renderPanel(open('gone.html', 1))
    expect(await screen.findByText('File deleted')).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()
  })
})
