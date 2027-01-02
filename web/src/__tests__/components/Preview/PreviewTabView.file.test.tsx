/** An .html file shown as its page (a file tab): its own bar, live reload, and comments. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { WorkspaceFileInfo } from '@/api/types'
import { PreviewTabView } from '@/components/Preview/PreviewTabView'
import { PREVIEW_NS } from '@/components/Preview/preview-protocol'
import type { DesignFeedback } from '@/lib/design-feedback'
import { queryKeys } from '@/queries/keys'

const WS = '/Users/me/project'
const ORIGIN = 'http://127.0.0.1:52011'
let isMobile = false
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => isMobile, MOBILE_QUERY: '(max-width: 767px)' }))

type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith(ORIGIN) ? new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

const entry = (path: string, mtime = 1): WorkspaceFileInfo => ({ path, name: path.split('/').pop() ?? path, size: 10, mtime, mime: 'text/html' })
const originalFetch = globalThis.fetch
let files: WorkspaceFileInfo[] = []
let bodies: Record<string, unknown>[] = []

beforeEach(() => {
  localStorage.clear()
  isMobile = false
  files = [entry('site/index.html'), entry('site/app.css'), entry('site/notes.md')]
  bodies = []
  globalThis.fetch = mock(async (input: unknown, raw?: unknown) => {
    const url = String(input)
    if (url.endsWith('/api/preview?for=human')) {
      const body = JSON.parse(String((raw as RequestInit | undefined)?.body)) as Record<string, unknown>
      bodies.push(body)
      const path = `/${String(body.path)}`
      return new Response(JSON.stringify({ id: 'files', workspace: WS, kind: 'file', target: WS, port: 52011, origin: ORIGIN, path, url: `${ORIGIN}${path}`, console_errors: 0 }))
    }
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WS, truncated: false, files }))
    return new Response(null, { status: 404 })
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

async function renderPage(path = 'site/index.html') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onSendComments = mock((..._args: unknown[]) => {})
  const onShowSource = mock((..._args: unknown[]) => {})
  const loaded = new Promise<void>((resolve) => document.addEventListener('load', () => resolve(), { capture: true, once: true }))
  const target = { kind: 'file' as const, path }
  const ui = () => (
    <QueryClientProvider client={client}>
      <PreviewTabView workspace={WS} tabId={`file:${path}`} target={target} file={files.find((f) => f.path === path)} navKey={0} onShowSource={onShowSource} onSendComments={onSendComments} />
    </QueryClientProvider>
  )
  let rerender: (node: React.ReactNode) => void = () => {}
  await act(async () => { rerender = render(ui()).rerender })
  const iframe = await waitFor(() => {
    const el = document.querySelector('iframe')
    if (!el) throw new Error('no frame yet')
    return el
  })
  await act(() => loaded)
  const frameWindow = iframe.contentWindow as Window
  const commands: Record<string, unknown>[] = []
  frameWindow.postMessage = ((data: Record<string, unknown>) => commands.push(data)) as typeof frameWindow.postMessage
  const say = (data: Record<string, unknown>) => act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { ns: PREVIEW_NS, v: 1, ...data }, origin: ORIGIN, source: frameWindow }))
  })
  say({ type: 'ready', path: `/${path}`, title: 'Home', status: 'ok' })
  /** The workspace changed: the listing is read again. */
  const listAgain = async () => {
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.coding.files(WS) }) })
    act(() => rerender(ui()))
  }
  return { iframe, say, commands, listAgain, onSendComments, onShowSource }
}

const reloads = (commands: Record<string, unknown>[]) => commands.filter((c) => c.type === 'reload')

describe('An .html file as its page', () => {
  it('runs the file under its own bar: no address to type in', async () => {
    const { iframe } = await renderPage()
    expect(bodies[0]).toEqual({ workspace: WS, path: 'site/index.html' })
    expect(iframe.getAttribute('src')).toBe(`${ORIGIN}/site/index.html`)
    expect(screen.getByRole('button', { name: 'File path site/index.html' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Preview address' })).toBeNull()
    expect(screen.getByRole('radio', { name: 'Page' }).getAttribute('aria-checked')).toBe('true')
  })

  it('switches to the source of the page on screen', async () => {
    const { say, onShowSource } = await renderPage()
    fireEvent.click(screen.getByRole('radio', { name: 'Source' }))
    expect(onShowSource).toHaveBeenLastCalledWith('site/index.html')
    say({ type: 'location', path: '/site/about%20us.html', title: 'About' })
    expect(screen.getByRole('button', { name: 'File path site/about us.html' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Source' }))
    expect(onShowSource).toHaveBeenLastCalledWith('site/about us.html')
  })

  it('offers Back once the page moved on to another', async () => {
    const { say, commands } = await renderPage()
    expect(screen.queryByRole('button', { name: /^Back/ })).toBeNull()
    say({ type: 'location', path: '/site/about.html', title: 'About' })
    fireEvent.click(screen.getByRole('button', { name: /^Back/ }))
    expect(commands).toContainEqual(expect.objectContaining({ type: 'history', dir: -1 }))
  })

  it('reloads when its file or a style beside it changes, and not for a note', async () => {
    const { commands, listAgain } = await renderPage()
    files = files.map((f) => (f.path.endsWith('.md') ? { ...f, mtime: 5 } : f))
    await listAgain()
    expect(reloads(commands)).toHaveLength(0)
    files = files.map((f) => (f.path.endsWith('.css') ? { ...f, mtime: 6 } : f))
    await listAgain()
    await waitFor(() => expect(reloads(commands)).toHaveLength(1))
    files = files.map((f) => (f.path.endsWith('.html') ? { ...f, mtime: 7 } : f))
    await listAgain()
    await waitFor(() => expect(reloads(commands)).toHaveLength(2))
  })

  it('keeps comments through a reload and sends them with the file they are on', async () => {
    const { say, commands, listAgain, onSendComments } = await renderPage()
    fireEvent.click(screen.getByRole('button', { name: /^Comment on an element/ }))
    say({ type: 'mode', mode: 'inspect' })
    say({ type: 'select', element: { selector: 'h1', tag: 'h1', id: null, classes: [], text: 'Hello', html: '<h1>', rect: { x: 0, y: 0, width: 10, height: 10 }, styles: {}, source: null, path: '/site/index.html' } })
    fireEvent.change(await screen.findByRole('textbox', { name: /^Comment/ }), { target: { value: 'Shorter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    files = files.map((f) => (f.path.endsWith('.css') ? { ...f, mtime: 6 } : f))
    await listAgain()
    await waitFor(() => expect(reloads(commands)).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: /Send to agent/ }))
    const sent = onSendComments.mock.calls[0][0] as DesignFeedback
    expect(sent.items.map((item) => item.comment)).toEqual(['Shorter'])
    expect(JSON.stringify(sent)).toContain('site/index.html')
  })

  it('on a phone, puts Comment at the foot of the page, in thumb reach', async () => {
    isMobile = true
    await renderPage()
    const tools = document.querySelector('[data-page-tools]')
    expect(tools?.className).toContain('order-last')
    expect(tools?.textContent).toContain('Comment')
  })
})
