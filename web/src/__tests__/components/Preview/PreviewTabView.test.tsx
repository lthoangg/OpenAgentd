import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { renderWithQuery, renderWithQueryAct } from '@/__tests__/helpers/comp-nz/render'
import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { PreviewTabView } from '@/components/Preview/PreviewTabView'
import { PREVIEW_NS } from '@/components/Preview/preview-protocol'
import type { PreviewTarget } from '@/api/preview'
import type { DesignFeedback } from '@/lib/design-feedback'
import { buildDesignFeedback } from '@/components/Preview/preview-comments'
import { usePreviewKeepAliveStore } from '@/stores/usePreviewKeepAliveStore'
import { useReturnedFeedbackStore } from '@/stores/useReturnedFeedbackStore'
import { useToastStore } from '@/stores/useToastStore'
import { useAgentStore } from '@/stores/useAgentStore'
import type { AgentStream } from '@/stores/useAgentStore/types'
import { useSkippableTimers } from '../../fake-timers'
import { hoverForTooltip } from '@/__tests__/helpers/tooltip'

const WS = '/Users/me/project'
const ORIGIN = 'http://127.0.0.1:52011'
const RELAY_ORIGIN = 'http://127.0.0.1:61000'
// The native relay (`preview_relay_open`) when the app talks to a remote server.
let relayError: string | null = null
// Where the relay listens; it moves when its port was taken meanwhile.
let relayOrigin = RELAY_ORIGIN
const MOVED_RELAY_ORIGIN = 'http://127.0.0.1:61001'
const invokeMock = mock(async (..._args: unknown[]) => {
  // Tauri rejects with the command's error string.
  if (relayError) throw relayError
  return { port: Number(relayOrigin.split(':')[2]), origin: relayOrigin }
})
mock.module('@tauri-apps/api/core', () => ({ invoke: invokeMock }))
let isMobile = false
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => isMobile, MOBILE_QUERY: '(max-width: 767px)' }))
const originalFetch = globalThis.fetch
let previewBodies: Record<string, unknown>[] = []
let workspaceFiles: { path: string; mtime: number }[] = []
// What `GET /api/preview/pages` answers, most recently changed first.
let workspacePages: string[] = []
// Workspace paths the preview API answers as "not a file".
let missingPaths = new Set<string>()
// Workspace paths whose preview answer waits until released (a slow start).
let heldPaths = new Map<string, Promise<void>>()
// Every preview answer waits on this while it is set (a listener that never answers).
let holdAll: Promise<void> | null = null

// The previewed page is simulated with postMessage: answer the iframe's own
// page load locally instead of reaching for the network.
type Interceptor = { beforeAsyncRequest?: (args: { request: Request }) => Promise<Response | void> }
const happyDOM = (window as unknown as { happyDOM?: { settings: { fetch: { interceptor: Interceptor | null } } } }).happyDOM
if (happyDOM) {
  happyDOM.settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => (request.url.startsWith(ORIGIN) || request.url.startsWith(RELAY_ORIGIN) || request.url.startsWith(MOVED_RELAY_ORIGIN) ? new Response('<!doctype html><html><head></head><body></body></html>', { headers: { 'content-type': 'text/html' } }) : undefined),
  }
}

beforeEach(() => {
  localStorage.clear()
  useToastStore.setState({ toasts: [] })
  isMobile = false
  previewBodies = []
  workspacePages = []
  workspaceFiles = []
  missingPaths = new Set()
  heldPaths = new Map()
  holdAll = null
  globalThis.fetch = mock(async (input: unknown, raw?: unknown) => {
    const url = String(input)
    const init = raw as RequestInit | undefined
    if (url.endsWith('/api/preview')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      previewBodies.push(body)
      if (holdAll) await holdAll
      if (typeof body.path === 'string') await heldPaths.get(body.path)
      if (typeof body.path === 'string' && missingPaths.has(body.path)) {
        return new Response(JSON.stringify({ detail: `'${body.path}' is not a file in the workspace.` }), { status: 422 })
      }
      const path = body.path ? `/${String(body.path)}` : '/pricing'
      return new Response(JSON.stringify({ id: 'p1', workspace: WS, kind: body.path ? 'file' : 'url', target: body.path ? WS : 'http://localhost:5173', port: 52011, origin: ORIGIN, path, url: `${ORIGIN}${path}`, console_errors: 0 }))
    }
    if (url.includes('/api/preview/pages?')) return new Response(JSON.stringify({ truncated: false, pages: workspacePages.map((path) => ({ path, mtime: 1 })) }))
    if (url.includes('/workspace/files/list')) return new Response(JSON.stringify({ workspace: WS, truncated: false, files: workspaceFiles }))
    return new Response(null, { status: 404 })
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  delete (window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__
  invokeMock.mockClear()
  relayError = null
  relayOrigin = RELAY_ORIGIN
})

async function renderView(
  target: PreviewTarget = { kind: 'url', url: 'http://localhost:5173/pricing' },
  onSendComments = mock((_text: unknown) => {}),
  onOpenTarget = mock((..._args: unknown[]) => {}),
  onPageTitle = mock((..._args: unknown[]) => {}),
  onSendText?: (...args: unknown[]) => void,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // happy-dom loads the iframe's page itself (answered by the interceptor
  // above) and fires a real `load` some time after mount, which runs
  // `onFrameLoad`. Wait for it here: on a busy CPU it otherwise lands in the
  // middle of a test's own scripted loads. Capture on the document so a load
  // during mount is not missed.
  const pageLoaded = new Promise<void>((resolve) => {
    const onLoad = (event: Event) => {
      if (!(event.target instanceof HTMLIFrameElement)) return
      document.removeEventListener('load', onLoad, true)
      resolve()
    }
    document.addEventListener('load', onLoad, true)
  })
  const view = (active: boolean) => (
    <QueryClientProvider client={queryClient}>
      <PreviewTabView workspace={WS} tabId="preview:1" target={target} navKey={0} onSendComments={onSendComments} onOpenTarget={onOpenTarget} onPageTitle={onPageTitle} onSendText={onSendText} active={active} />
    </QueryClientProvider>
  )
  let rerender: (ui: React.ReactNode) => void = () => {}
  await act(async () => {
    rerender = render(view(true)).rerender
  })
  const setActive = (active: boolean) => act(() => rerender(view(active)))
  const iframe = await waitFor(() => {
    const el = document.querySelector('iframe')
    if (!el) throw new Error('no iframe yet')
    return el as HTMLIFrameElement
  })
  await act(() => pageLoaded)
  const frameWindow = iframe.contentWindow as Window
  const commands: Record<string, unknown>[] = []
  frameWindow.postMessage = ((data: Record<string, unknown>) => commands.push(data)) as typeof frameWindow.postMessage
  return { iframe, frameWindow, commands, onSendComments, onOpenTarget, onPageTitle, setActive }
}

// A loaded page has 0.8 s to answer before it counts as having no script.
// Tests that judge a load skip that grace instead of sitting it out.
let grace: ReturnType<typeof useSkippableTimers> | null = null
afterEach(() => {
  grace?.restore()
  grace = null
})
const skippableGrace = () => (grace = useSkippableTimers({ atLeast: 500 }))

function fromPage(frameWindow: Window, data: Record<string, unknown>, origin = ORIGIN) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: { ns: PREVIEW_NS, v: 1, ...data }, origin, source: frameWindow }))
  })
}

/** Type into the address bar and press Enter. */
function enterAddress(value: string) {
  const address = screen.getByRole('textbox', { name: 'Preview address' })
  fireEvent.focus(address)
  fireEvent.change(address, { target: { value } })
  fireEvent.submit(address.closest('form') as HTMLFormElement)
}

const element = {
  selector: 'main > button.cta',
  tag: 'button',
  id: null,
  classes: ['cta'],
  text: 'Start free',
  html: '<button class="cta">',
  rect: { x: 10, y: 10, width: 80, height: 20 },
  styles: {},
  source: { file: `${WS}/src/Pricing.tsx`, line: 42, component: 'Pricing' },
  path: '/pricing',
}

describe('PreviewTabView', () => {
  /** Ready the page, turn Comment on, pick the element, and add a comment. */
  async function addComment(frameWindow: Window, text: string, picked: typeof element = element) {
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    const design = await waitFor(() => {
      const button = screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    })
    fireEvent.click(design)
    fromPage(frameWindow, { type: 'select', element: picked })
    const box = await screen.findByRole('textbox', { name: 'Comment' })
    fireEvent.change(box, { target: { value: text } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    await screen.findByText(text)
  }

  it('frames the preview listener and shows the dev server address', async () => {
    const { iframe } = await renderView()
    expect(iframe.getAttribute('src')).toBe(`${ORIGIN}/pricing`)
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-top-navigation')
    expect(previewBodies[0]).toEqual({ workspace: WS, url: 'http://localhost:5173/pricing' })
    const address = screen.getByRole('textbox', { name: 'Preview address' }) as HTMLInputElement
    // At rest the field leaves out http://, which every local page has; focus shows the whole address.
    await waitFor(() => expect(address.value).toBe('localhost:5173/pricing'))
    fireEvent.focus(address)
    expect(address.value).toBe('http://localhost:5173/pricing')
    fireEvent.blur(address)
    expect(address.value).toBe('localhost:5173/pricing')
  })

  it('keeps the page asked for last when an earlier one answers after it', async () => {
    let release!: () => void
    heldPaths.set('a.html', new Promise<void>((resolve) => { release = resolve }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = (path: string) => (
      <QueryClientProvider client={client}>
        <PreviewTabView workspace={WS} tabId="preview:1" target={{ kind: 'file', path }} navKey={0} onSendComments={() => {}} onOpenTarget={() => {}} />
      </QueryClientProvider>
    )
    const { rerender } = render(view('a.html'))
    await waitFor(() => expect(previewBodies.map((b) => b.path)).toEqual(['a.html']))
    rerender(view('b.html'))
    await waitFor(() => expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/b.html`))

    await act(async () => { release() })
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(`${ORIGIN}/b.html`)
  })

  it('tells the keep-alive it shows the preview while mounted, with its listener id', async () => {
    usePreviewKeepAliveStore.getState().reset()
    const { iframe } = await renderView()
    expect(iframe).toBeTruthy()
    await waitFor(() => expect(Object.values(usePreviewKeepAliveStore.getState().tabs)).toEqual([{ key: `${WS}|url:http://localhost:5173`, previewId: 'p1' }]))
    cleanup()
    expect(usePreviewKeepAliveStore.getState().tabs).toEqual({})
  })

  it('enables Comment only once the page reports ready from its own origin', async () => {
    const { frameWindow } = await renderView()
    const design = () => screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
    expect(design().disabled).toBe(true)
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' }, 'http://evil.example')
    expect(design().disabled).toBe(true)
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect(design().disabled).toBe(false))
    expect((screen.getByRole('textbox', { name: 'Preview address' }) as HTMLInputElement).value).toBe('localhost:5173/pricing')
  })

  it('collects design comments and sends them to the composer', async () => {
    const { frameWindow, commands, onSendComments } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    const design = await waitFor(() => {
      const button = screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    })
    fireEvent.click(design)
    await waitFor(() => expect(commands.some((c) => c.type === 'set-mode' && c.mode === 'inspect')).toBe(true))
    expect(design.getAttribute('aria-pressed')).toBe('true')

    fromPage(frameWindow, { type: 'select', element })
    const box = await screen.findByRole('textbox', { name: 'Comment' })
    fireEvent.change(box, { target: { value: 'Make this larger' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))

    expect(await screen.findByText('1 comment')).toBeTruthy()
    await waitFor(() => expect(commands.some((c) => c.type === 'pins' && Array.isArray(c.pins) && c.pins.length === 1)).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: /Send to agent/ }))
    expect(onSendComments).toHaveBeenCalledTimes(1)
    const feedback = onSendComments.mock.calls[0][0] as DesignFeedback
    expect(feedback.where).toBe('http://localhost:5173/pricing')
    expect(feedback.items).toEqual([expect.objectContaining({ n: 1, element: '<button.cta>', text: 'Start free', selector: 'main > button.cta', source: '@src/Pricing.tsx#L42-L71', comment: 'Make this larger' })])
    expect(screen.queryByText('1 comment')).toBeNull()
  })

  it('edits a comment in the list, and keeps picking after each comment', async () => {
    const { frameWindow, commands, onSendComments } = await renderView()
    await addComment(frameWindow, 'Make this larger')
    // Comment stays on: the next element is one click away.
    expect(screen.getByRole('button', { name: /Stop commenting/ }).getAttribute('aria-pressed')).toBe('true')
    expect(commands.filter((c) => c.type === 'set-mode').at(-1)?.mode).toBe('inspect')

    fireEvent.click(screen.getByRole('button', { name: 'Edit comment 1' }))
    const box = screen.getByRole('textbox', { name: 'Edit comment 1' })
    fireEvent.change(box, { target: { value: 'Make this much larger' } })
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    expect(screen.getByText('Make this much larger')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Edit comment 1' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment 1' }), { target: { value: 'discarded' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel edit' }))
    expect(screen.queryByText('discarded')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Send to agent/ }))
    expect((onSendComments.mock.calls[0][0] as DesignFeedback).items[0].comment).toBe('Make this much larger')
  })

  it('removes a comment with the shared × (CloseButton at row size, named for the comment)', async () => {
    const { frameWindow } = await renderView()
    await addComment(frameWindow, 'Make this larger')

    const remove = screen.getByRole('button', { name: 'Remove comment 1' })
    expect(remove.hasAttribute('data-close-button')).toBe(true)
    expect(remove.className).toContain('size-6')
    expect(remove.querySelector('svg')?.getAttribute('width')).toBe('14')
    fireEvent.click(remove)
    expect(screen.queryByText('1 comment')).toBeNull()
  })

  it('toggles picking with Alt+C from the dock or the page', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    const pressed = () => screen.getByRole('button', { name: /^Comment|Stop commenting/ }).getAttribute('aria-pressed')
    await waitFor(() => expect((screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByRole('button', { name: /^Comment/ }).getAttribute('aria-label')).toMatch(/\((⌥C|Alt\+C)\)/)

    fireEvent.keyDown(window, { key: 'ç', code: 'KeyC', altKey: true })
    expect(pressed()).toBe('true')
    // Typing in a field is left alone.
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Preview address' }), { key: 'ç', code: 'KeyC', altKey: true })
    expect(pressed()).toBe('true')
    // The page forwards the shortcut when focus is inside it.
    fromPage(frameWindow, { type: 'shortcut', name: 'toggle-design' })
    expect(pressed()).toBe('false')
    fireEvent.keyDown(window, { key: 'c', code: 'KeyC', altKey: true, metaKey: true })
    expect(pressed()).toBe('false')
  })

  it('ignores the shortcut while the tab is in the background', async () => {
    await renderWithQueryAct(<PreviewTabView workspace={WS} tabId="preview:1" target={{ kind: 'url', url: 'http://localhost:5173/pricing' }} navKey={0} active={false} />)
    const iframe = await waitFor(() => document.querySelector('iframe') as HTMLIFrameElement)
    fromPage(iframe.contentWindow as Window, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect((screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.keyDown(window, { key: 'ç', code: 'KeyC', altKey: true })
    expect(screen.getByRole('button', { name: /^Comment/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('closes its tab when the page forwards the close-tab shortcut', async () => {
    const onRequestClose = mock((_tabId: unknown) => {})
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = (active: boolean) => (
      <QueryClientProvider client={queryClient}>
        <PreviewTabView workspace={WS} tabId="preview:1" target={{ kind: 'url', url: 'http://localhost:5173/pricing' }} navKey={0} active={active} onRequestClose={onRequestClose} />
      </QueryClientProvider>
    )
    let rerender: (ui: React.ReactElement) => void = () => {}
    await act(async () => { rerender = render(view(false)).rerender })
    const iframe = await waitFor(() => document.querySelector('iframe') as HTMLIFrameElement)
    const frameWindow = iframe.contentWindow as Window
    // A background tab never closes itself.
    fromPage(frameWindow, { type: 'shortcut', name: 'close-tab' })
    expect(onRequestClose).not.toHaveBeenCalled()

    await act(async () => { rerender(view(true)) })
    fromPage(frameWindow, { type: 'shortcut', name: 'close-tab' })
    expect(onRequestClose).toHaveBeenCalledWith('preview:1')
    // Messages from anywhere else are ignored.
    fromPage(frameWindow, { type: 'shortcut', name: 'close-tab' }, 'http://evil.example')
    expect(onRequestClose).toHaveBeenCalledTimes(1)
  })

  it('sends the page its keymap and replays forwarded keys through the app', async () => {
    const { iframe, frameWindow, commands } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect(commands.some((c) => c.type === 'keymap')).toBe(true))
    const keymap = commands.find((c) => c.type === 'keymap')?.keymap as { chords: { key: string; alt: boolean }[]; escape: boolean }
    expect(keymap.escape).toBe(true)
    expect(keymap.chords).toContainEqual(expect.objectContaining({ key: 'c', alt: true }))
    expect(keymap.chords).toContainEqual(expect.objectContaining({ key: 'w' }))

    const design = await waitFor(() => {
      const button = screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    })
    iframe.focus()
    const forward = (origin: string) => act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { ns: 'openagentd-keys', v: 1, type: 'key', key: 'ç', code: 'KeyC', altKey: true },
        origin,
        source: frameWindow,
      }))
    })
    forward('http://evil.example')
    expect(design.getAttribute('aria-pressed')).toBe('false')
    forward(ORIGIN)
    expect(design.getAttribute('aria-pressed')).toBe('true')
  })

  it('counts console errors from the page', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'console', entries: [{ level: 'error', message: 'boom', url: '/', ts: 0 }, { level: 'log', message: 'hi', url: '/', ts: 0 }] })
    const button = await screen.findByRole('button', { name: 'Console (1 error)' })
    fireEvent.click(button)
    // The panel opens on what the chip counted.
    expect(screen.getByRole('radio', { name: 'Errors 1' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('boom')).toBeTruthy()
    expect(screen.queryByText('hi')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'All 2' }))
    expect(screen.getByText('hi')).toBeTruthy()
    expect(screen.getByText('boom')).toBeTruthy()
  })

  it("opens the console from the address bar's error chip, and sends the errors with the page's address to the chat", async () => {
    const onSendText = mock((..._args: unknown[]) => {})
    const { frameWindow } = await renderView(undefined, undefined, undefined, undefined, onSendText)
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    fromPage(frameWindow, { type: 'console', entries: [{ level: 'error', message: 'TypeError: x is undefined', url: '/', ts: 0 }, { level: 'log', message: 'hi', url: '/', ts: 0 }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Open the console: 1 error' }))
    fireEvent.click(within(screen.getByRole('region', { name: 'Preview console' })).getByRole('button', { name: 'Send to agent' }))
    expect(onSendText).toHaveBeenCalledWith('The page http://localhost:5173/pricing in the Preview tab logged this error:\n\n```text\nTypeError: x is undefined\n```')
  })

  it('opens the console on All when the page logged no error, and filters to warnings', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'console', entries: [{ level: 'warn', message: 'careful', url: '/', ts: 0 }, { level: 'log', message: 'hi', url: '/', ts: 0 }] })
    fireEvent.click(await screen.findByRole('button', { name: 'Console' }))
    expect(screen.getByRole('radio', { name: 'All 2' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('hi')).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: 'Warnings 1' }))
    expect(screen.getByText('careful')).toBeTruthy()
    expect(screen.queryByText('hi')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Errors 0' }))
    expect(screen.getByRole('heading', { name: 'No errors' })).toBeTruthy()
  })

  it('closes the console from its own ×', async () => {
    await renderView()
    fireEvent.click(await screen.findByRole('button', { name: 'Console' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close console' }))
    expect(screen.queryByRole('region', { name: 'Preview console' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Console' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the newest console line in view, unless the list was scrolled up', async () => {
    const { frameWindow } = await renderView()
    fireEvent.click(await screen.findByRole('button', { name: 'Console' }))
    const line = (message: string) => fromPage(frameWindow, { type: 'console', entries: [{ level: 'log', message, url: '/', ts: 0 }] })
    line('one')
    const list = screen.getByRole('list', { name: 'Console output' })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 500 })
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 100 })
    line('two')
    expect(list.scrollTop).toBe(500)
    // Scrolled up to read an earlier line: new lines no longer move the list.
    list.scrollTop = 120
    fireEvent.scroll(list)
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 900 })
    line('three')
    expect(list.scrollTop).toBe(120)
  })

  it('starts the console afresh on each new page, as a browser does', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok', doc: 'a' })
    fromPage(frameWindow, { type: 'console', entries: [{ level: 'error', message: 'boom', url: '/', ts: 0 }] })
    // The same page answering hello keeps its output.
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok', doc: 'a' })
    expect(await screen.findByRole('button', { name: 'Console (1 error)' })).toBeTruthy()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok', doc: 'b' })
    expect(await screen.findByRole('button', { name: 'Console' })).toBeTruthy()
  })

  it('shows an empty state, not a stray line, in a console with no output', async () => {
    await renderView()
    fireEvent.click(await screen.findByRole('button', { name: 'Console' }))
    expect(screen.getByRole('heading', { name: 'No console output yet' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'All 0' }).getAttribute('aria-checked')).toBe('true')
  })

  it('names the reload "Refresh" (not Reload), the same word as every Refresh in the canvas', async () => {
    await renderView()
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull()
  })

  it('shows its own "Nothing is running" state for a server that is down, with Back, Forward and Comment off', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Waiting for localhost:5173', status: 'down' })
    expect(await screen.findByText('Nothing is running on localhost:5173 yet')).toBeTruthy()
    // Words only: no icon chip above the title.
    expect(screen.getByRole('heading', { name: 'Nothing is running on localhost:5173 yet' }).parentElement?.previousElementSibling).toBeNull()
    const back = screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement
    expect(back.disabled).toBe(true)
    expect(back.getAttribute('aria-description')).toBe("Can't go back: nothing is running on localhost:5173 yet")
    expect((screen.getByRole('button', { name: 'Forward' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Comment (unavailable on this page)' }) as HTMLButtonElement).disabled).toBe(true)

    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect(screen.queryByText('Nothing is running on localhost:5173 yet')).toBeNull())
    expect((screen.getByRole('button', { name: /^Comment on an element/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it("names the tab after the page's title as it loads and navigates, not after the server's waiting page", async () => {
    const { frameWindow, onPageTitle } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Waiting for localhost:5173', status: 'down' })
    fromPage(frameWindow, { type: 'location', path: '/pricing', title: 'Waiting for localhost:5173' })
    expect(onPageTitle).not.toHaveBeenCalled()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect(onPageTitle).toHaveBeenLastCalledWith('preview:1', 'Pricing', '/pricing'))
    fromPage(frameWindow, { type: 'location', path: '/about', title: 'About us' })
    await waitFor(() => expect(onPageTitle).toHaveBeenLastCalledWith('preview:1', 'About us', '/about'))
  })

  it('leads the address with the host at rest, the path muted after it', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    const rest = await waitFor(() => {
      const el = document.querySelector('[data-address-at-rest]')
      if (!el) throw new Error('no address')
      return el
    })
    expect([...rest.children].map((c) => c.textContent)).toEqual(['localhost:5173', '/pricing'])
    // The field keeps the whole address for assistive tech.
    expect((screen.getByRole('textbox', { name: 'Preview address' }) as HTMLInputElement).value).toBe('localhost:5173/pricing')
  })

  it('stops retrying a server that is down while the tab is out of sight, and retries again when it shows', async () => {
    const { frameWindow, setActive } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/', title: 'Waiting for localhost:5173', status: 'down' })
    await screen.findByText('Nothing is running on localhost:5173 yet')
    // The proxy's waiting page reloads itself every 2 s; out of sight it is unloaded.
    setActive(false)
    expect(document.querySelector('iframe')).toBeNull()
    setActive(true)
    expect(document.querySelector('iframe')).not.toBeNull()
  })

  it('keeps a page that loaded framed while the tab is out of sight', async () => {
    const { frameWindow, setActive } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/', title: 'Pricing', status: 'ok' })
    setActive(false)
    expect(document.querySelector('iframe')).not.toBeNull()
  })

  it('with no page to offer, asks the agent to start the server instead of leaving a dead end', async () => {
    workspacePages = []
    const onSendText = mock((..._args: unknown[]) => {})
    const { frameWindow } = await renderView(undefined, undefined, undefined, undefined, onSendText)
    fromPage(frameWindow, { type: 'ready', path: '/', title: 'Waiting for localhost:5173', status: 'down' })
    await screen.findByText('Nothing is running on localhost:5173 yet')
    // Another path on the same server is down too: not offered.
    expect(screen.queryByRole('navigation', { name: 'Pages to open' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Ask the agent to start it' }))
    expect(onSendText).toHaveBeenCalledWith('Start the dev server for localhost:5173 and open it in the Preview tab.')
  })

  it('offers pages to open when nothing runs at the address, and opens the one chosen', async () => {
    workspacePages = ['docs/site.html']
    const { frameWindow, onOpenTarget } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Waiting for localhost:5173', status: 'down' })
    const pages = await screen.findByRole('navigation', { name: 'Pages to open' })
    fireEvent.click(await within(pages).findByRole('button', { name: 'Open docs/site.html' }))
    await waitFor(() => expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'file', path: 'docs/site.html' }))
  })

  it('a coming back whose listener never answers does not block the next one', async () => {
    await renderView()
    const timers = (grace = useSkippableTimers({ atLeast: 5000 }))
    holdAll = new Promise<void>(() => {})
    const asked = previewBodies.length
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(previewBodies.length).toBe(asked + 1))
    // Past the coming back's deadline, the next one asks again.
    await act(async () => { timers.skip(30_000) })
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(previewBodies.length).toBe(asked + 2))
  })

  it('shows a loading bar from the moment the page starts to leave until the next one loads', async () => {
    const { iframe, frameWindow } = await renderView()
    expect(screen.queryByRole('progressbar', { name: 'Loading page' })).toBeNull()
    fromPage(frameWindow, { type: 'leaving' })
    expect(screen.getByRole('progressbar', { name: 'Loading page' })).toBeTruthy()
    fireEvent.load(iframe)
    expect(screen.queryByRole('progressbar', { name: 'Loading page' })).toBeNull()
  })

  it('stops commenting on Esc pressed in the dock, not only in the page', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    const design = await waitFor(() => {
      const button = screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    })
    fireEvent.click(design)
    const stop = screen.getByRole('button', { name: /^Stop commenting/ })
    expect(stop.getAttribute('aria-pressed')).toBe('true')
    stop.focus()
    fireEvent.keyDown(stop, { key: 'Escape' })
    expect(screen.getByRole('button', { name: /^Comment on an element/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('on a phone, folds Console and Open in your browser into a More menu', async () => {
    isMobile = true
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'console', entries: [{ level: 'error', message: 'boom', url: '/', ts: 0 }] })

    expect(screen.queryByRole('button', { name: /^Console/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open in your browser' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Preview address' })).toBeTruthy()

    // The address bar's chip counts them; the menu lists the console with its count.
    expect(screen.getByRole('button', { name: 'Open the console: 1 error' }).textContent).toBe('1 error')
    fireEvent.click(screen.getByRole('button', { name: 'More preview actions' }))
    expect(screen.queryByRole('menuitem', { name: /^Comment/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: 'Open in your browser' })).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Console (1 error)' }))
    expect(screen.getByText('boom')).toBeTruthy()

    // Open, the row says what a tap does now.
    fireEvent.click(screen.getByRole('button', { name: 'More preview actions' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Hide console' }))
    expect(screen.queryByText('boom')).toBeNull()
  })

  it("on a phone, shrinks the bar to one line while the page scrolls down, back on scroll up or a tap", async () => {
    isMobile = true
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    fromPage(frameWindow, { type: 'console', entries: [{ level: 'error', message: 'boom', url: '/', ts: 0 }] })
    fromPage(frameWindow, { type: 'scroll', dir: 'down' })
    const slim = await screen.findByRole('button', { name: 'Show the preview tools: localhost:5173, 1 error' })
    expect(screen.queryByRole('textbox', { name: 'Preview address' })).toBeNull()
    fromPage(frameWindow, { type: 'scroll', dir: 'up' })
    await screen.findByRole('textbox', { name: 'Preview address' })
    fromPage(frameWindow, { type: 'scroll', dir: 'down' })
    fireEvent.click(await screen.findByRole('button', { name: /^Show the preview tools/ }))
    expect(screen.getByRole('textbox', { name: 'Preview address' })).toBeTruthy()
    expect(slim.isConnected).toBe(false)
  })

  it('on a phone, Comment is a button on the bar, and a line says commenting is on', async () => {
    isMobile = true
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    const comment = await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Comment on an element' }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    })
    // 44px, and it says what it does in words.
    expect(comment.className).toMatch(/(^|\s)h-11!(\s|$)/)
    expect(comment.textContent).toBe('Comment')
    fireEvent.click(comment)
    expect(screen.getByRole('button', { name: 'Stop commenting' }).getAttribute('aria-pressed')).toBe('true')
    const line = screen.getByText('Tap an element to comment').closest('[role="status"]') as HTMLElement
    // Above the bar, which is the last thing on a phone's screen.
    expect(line.className).toContain('order-last')
    expect(line.compareDocumentPosition(screen.getByRole('textbox', { name: 'Preview address' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText('Tap an element to comment')).toBeNull()
    expect(screen.getByRole('button', { name: 'Comment on an element' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('on a phone, the comments are one row that opens, with Clear inside', async () => {
    isMobile = true
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    fireEvent.click(await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Comment on an element' }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    }))
    fromPage(frameWindow, { type: 'select', element })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Comment' }), { target: { value: 'Make this larger' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))

    const row = await screen.findByRole('button', { name: '1 comment' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Make this larger')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull()
    expect(screen.getByRole('button', { name: /Send to agent/ })).toBeTruthy()

    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Make this larger')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy()
  })

  it('says commenting is on in a line under the bar, with Done to stop', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    expect(screen.queryByText('Click an element to comment')).toBeNull()
    fireEvent.click(await waitFor(() => {
      const button = screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    }))
    const line = screen.getByText('Click an element to comment').closest('[role="status"]') as HTMLElement
    expect(line.textContent).toContain('Esc')
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByText('Click an element to comment')).toBeNull()
    expect(screen.getByRole('button', { name: /^Comment on an element/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('takes back Clear, and the × on one comment, with Undo', async () => {
    const { frameWindow } = await renderView()
    await addComment(frameWindow, 'Make this larger')
    fromPage(frameWindow, { type: 'select', element: { ...element, selector: 'footer > nav' } })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Comment' }), { target: { value: 'These links wrap' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    await screen.findByText('2 comments')

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByText('2 comments')).toBeNull()
    const cleared = useToastStore.getState().toasts.at(-1)
    expect(cleared?.title).toBe('Cleared 2 comments')
    expect(cleared?.action?.label).toBe('Undo')
    act(() => cleared?.action?.onAction())
    expect(screen.getByText('2 comments')).toBeTruthy()
    expect(screen.getByText('Make this larger')).toBeTruthy()
    expect(screen.getByText('These links wrap')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remove comment 1' }))
    expect(screen.queryByText('Make this larger')).toBeNull()
    const removed = useToastStore.getState().toasts.at(-1)
    expect(removed?.title).toBe('Removed comment 1')
    act(() => removed?.action?.onAction())
    // Back where it was, with its number.
    expect(screen.getAllByRole('listitem').map((item) => item.textContent?.slice(0, 1))).toEqual(['1', '2'])
    expect(screen.getByText('Make this larger')).toBeTruthy()
  })

  it('gives a comment restored after new ones were added the next free number', async () => {
    const { frameWindow, onSendComments } = await renderView()
    await addComment(frameWindow, 'First')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    const cleared = useToastStore.getState().toasts.at(-1)
    fromPage(frameWindow, { type: 'select', element })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Comment' }), { target: { value: 'Second' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add comment' }))
    await screen.findByText('Second')
    act(() => cleared?.action?.onAction())
    fireEvent.click(screen.getByRole('button', { name: /Send to agent/ }))
    const items = (onSendComments.mock.calls[0][0] as DesignFeedback).items
    expect(items.map((item) => [item.n, item.comment])).toEqual([[1, 'Second'], [2, 'First']])
  })

  it('shows a comment\'s pin on the page when the comment is clicked', async () => {
    const { frameWindow, commands } = await renderView()
    await addComment(frameWindow, 'Make this larger')
    fireEvent.click(screen.getByRole('button', { name: 'Show comment 1 on the page' }))
    expect(commands).toContainEqual(expect.objectContaining({ type: 'show-pin', n: 1 }))
  })

  it('says beside Add comment which keys add it', async () => {
    const { frameWindow } = await renderView()
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    fireEvent.click(await waitFor(() => {
      const button = screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement
      if (button.disabled) throw new Error('not ready')
      return button
    }))
    fromPage(frameWindow, { type: 'select', element })
    await screen.findByRole('textbox', { name: 'Comment' })
    const hint = screen.getByRole('group', { name: 'New comment' }).querySelector('kbd')
    expect(hint?.textContent).toMatch(/↵|Enter/)
    // No keyboard to press it on, on touch.
    expect(hint?.className).toContain('pointer-coarse:hidden')
  })

  it('says a fixed-size frame\'s size under the page', async () => {
    await renderView()
    expect(document.querySelector('[data-frame-caption]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Device size' }))
    fireEvent.click(await screen.findByRole('option', { name: /^Mobile/ }))
    await waitFor(() => expect(document.querySelector('[data-frame-caption]')?.textContent).toBe('390 × 844'))
  })

  it('shows a page the agent opened at a phone size at that size', async () => {
    await renderView({ kind: 'url', url: 'http://localhost:5173/pricing', device: 'phone' })
    await waitFor(() => expect(document.querySelector('[data-frame-caption]')?.textContent).toBe('390 × 844'))
  })

  it('shows a page the agent opened in landscape on its side', async () => {
    await renderView({ kind: 'url', url: 'http://localhost:5173/pricing', device: 'phone', orientation: 'landscape' })
    await waitFor(() => expect(document.querySelector('[data-frame-caption]')?.textContent).toBe('844 × 390'))
    expect(screen.getByRole('button', { name: 'Rotate' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('follows an orientation the agent asks for while the tab is open', async () => {
    usePreviewKeepAliveStore.getState().reset()
    await renderView()
    act(() => usePreviewKeepAliveStore.getState().registerAgent(WS, { kind: 'url', url: 'http://localhost:5173/pricing', device: 'tablet', orientation: 'landscape' }))
    await waitFor(() => expect(document.querySelector('[data-frame-caption]')?.textContent).toMatch(/^1024 × 768/))
    usePreviewKeepAliveStore.getState().reset()
  })

  it('follows a size the agent asks for while the tab is open, before its call ends', async () => {
    usePreviewKeepAliveStore.getState().reset()
    await renderView()
    expect(document.querySelector('[data-frame-caption]')).toBeNull()
    act(() => usePreviewKeepAliveStore.getState().registerAgent(WS, { kind: 'url', url: 'http://localhost:5173/pricing', device: 'tablet' }))
    await waitFor(() => expect(document.querySelector('[data-frame-caption]')?.textContent).toMatch(/^768 × 1024/))
    usePreviewKeepAliveStore.getState().reset()
  })

  it('on a phone, shows the size button as pressed while a fixed size is chosen', async () => {
    isMobile = true
    await renderView()
    const sizeButton = () => screen.getByRole('button', { name: 'Device size' })
    // Plain like the tools beside it at the phone's own width; the keycap fill once a size is fixed.
    expect(sizeButton().className).toContain('bg-transparent!')
    fireEvent.click(sizeButton())
    fireEvent.click(await screen.findByRole('option', { name: /^Desktop/ }))
    await waitFor(() => expect(sizeButton().className).not.toContain('bg-transparent!'))
    expect(sizeButton().className).toContain('bg-(--bg-key)')
  })

  it('gives the size label room by the panel\'s width, not the window\'s', async () => {
    await renderView()
    const label = Array.from(screen.getByRole('button', { name: 'Device size' }).querySelectorAll('span')).find((span) => span.textContent === 'Responsive' && span.children.length === 0) as HTMLElement
    expect(label.className).toContain('@lg:inline')
    expect(label.className).not.toContain('sm:inline')
    expect(label.closest('[data-preview-toolbar]')?.className).toContain('@container')
  })

  it('on a phone, puts the address bar at the bottom', async () => {
    isMobile = true
    await renderView()
    const bar = screen.getByRole('textbox', { name: 'Preview address' }).closest('[data-preview-toolbar]')!
    expect(bar.getAttribute('data-preview-toolbar')).toBe('bottom')
    expect(bar.className).toContain('order-last')
  })

  it('on a phone, puts the address as a 44px pill on its own line over 44px round tools', async () => {
    isMobile = true
    await renderView()
    const controls = [
      screen.getByRole('button', { name: 'Device size' }),
      screen.getByRole('button', { name: 'More preview actions' }),
      screen.getByRole('button', { name: 'Refresh' }),
    ]
    for (const control of controls) expect(control.className).toMatch(/(^|\s)(size|h)-11!?(\s|$)/)
    const address = screen.getByRole('textbox', { name: 'Preview address' })
    expect(address.className).toContain('h-(--phone-row)')
    expect(address.className).toContain('rounded-full')
    expect(address.closest('form')?.className).toContain('basis-full')
    expect(address.closest('form')?.parentElement?.className).toContain('min-h-10')
  })

  it('has a 32px address field in text-xs, not the 24px 11px one', async () => {
    await renderView()
    const address = screen.getByRole('textbox', { name: 'Preview address' })
    expect(address.className).toMatch(/(^|\s)h-8(\s|$)/)
    expect(address.className).toMatch(/(^|\s)text-xs(\s|$)/)
    expect(address.className).not.toMatch(/text-meta|(^|\s)h-6(\s|$)/)
  })

  it('types the address like a browser bar: no capitals, corrections or spell check, a URL keyboard with Go', async () => {
    await renderView()
    const address = screen.getByRole('textbox', { name: 'Preview address' })
    expect(address.getAttribute('autocapitalize')).toBe('off')
    expect(address.getAttribute('autocorrect')).toBe('off')
    expect(address.getAttribute('spellcheck')).toBe('false')
    expect(address.getAttribute('inputmode')).toBe('url')
    expect(address.getAttribute('enterkeyhint')).toBe('go')
  })

  it('says why Back and Forward are disabled, and enables them once the page is ready', async () => {
    const { frameWindow } = await renderView()
    const back = screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement
    const forward = screen.getByRole('button', { name: 'Forward' }) as HTMLButtonElement
    expect(back.disabled).toBe(true)
    expect(back.getAttribute('aria-description')).toBe("Can't go back yet: the page is still loading")
    expect(forward.getAttribute('aria-description')).toBe("Can't go forward yet: the page is still loading")

    // The tooltip says the reason, not just "Back", while the button is disabled.
    const tip = await hoverForTooltip(() => fireEvent.mouseEnter(back.parentElement as HTMLElement))
    expect(tip.textContent).toBe("Can't go back yet: the page is still loading")
    fireEvent.mouseLeave(back.parentElement as HTMLElement)

    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect((screen.getByRole('button', { name: 'Back' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByRole('button', { name: 'Back' }).getAttribute('aria-description')).toBeNull()
  })

  it('names the missing script when the page never answers, and calls the tool Comment', async () => {
    const { iframe } = await renderView()
    const timers = skippableGrace()
    fireEvent.load(iframe)
    act(() => timers.skip(800))
    expect(await screen.findByText(/Comment tools and the console are unavailable on this page/, undefined, { timeout: 2000 })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Back' }).getAttribute('aria-description')).toBe("Can't go back on this page: it did not load the OpenAgentd page script")
    expect(screen.getByRole('button', { name: 'Comment (unavailable on this page)' })).toBeTruthy()
    // The old names are gone from the toolbar.
    expect(screen.queryByRole('button', { name: /Design|Inspect/ })).toBeNull()
  })

  it('labels the comment box and list "comment", not "design comment"', async () => {
    const { frameWindow } = await renderView()
    await addComment(frameWindow, 'Make this larger')
    expect(screen.getByRole('region', { name: 'Comments' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: /design/i })).toBeNull()
  })

  it('keeps the tools when the page reloads again before the first load is judged', async () => {
    const { iframe, frameWindow, commands } = await renderView({ kind: 'url', url: 'http://localhost:5173/#features' })
    const timers = skippableGrace()
    // Page 1: ready on DOMContentLoaded, then load, answered hello.
    fromPage(frameWindow, { type: 'ready', path: '/', title: 'A', status: 'ok' })
    fireEvent.load(iframe)
    fromPage(frameWindow, { type: 'ready', path: '/', title: 'A', status: 'ok' })
    // Page 2 (a dev-server full reload) lands inside the grace window.
    act(() => timers.skip(300))
    fromPage(frameWindow, { type: 'ready', path: '/#features', title: 'A', status: 'ok' })
    fireEvent.load(iframe)
    fromPage(frameWindow, { type: 'ready', path: '/#features', title: 'A', status: 'ok' })
    expect(commands.filter((c) => c.type === 'hello')).toHaveLength(2)
    // Past the first load's grace period and the second's.
    act(() => timers.skip(1000))
    expect(screen.queryByText(/did not load the OpenAgentd page script/)).toBeNull()
    expect((screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('says so when a loaded page never answers the inspector', async () => {
    const { iframe } = await renderView()
    const timers = skippableGrace()
    fireEvent.load(iframe)
    act(() => timers.skip(800))
    expect(await screen.findByText(/did not load the OpenAgentd page script/, undefined, { timeout: 2000 })).toBeTruthy()
    expect((screen.getByRole('button', { name: /^Comment/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows when the agent is using the page', async () => {
    const { frameWindow } = await renderView()
    expect(screen.queryByRole('status', { name: /agent/i })).toBeNull()
    fromPage(frameWindow, { type: 'agent', action: 'click' }, 'http://evil.example')
    expect(screen.queryByText(/is using this page/)).toBeNull()
    fromPage(frameWindow, { type: 'agent', action: 'click' })
    expect(screen.getByText('is using this page: click')).toBeTruthy()
  })

  it('takes back feedback removed from the composer into its comment list', async () => {
    const feedback = buildDesignFeedback({
      comments: [{ id: 'x', n: 1, element: { ...element, role: null, ariaLabel: null }, text: 'Make this larger' }],
      workspace: WS,
      origin: 'http://localhost:5173',
      device: 'Desktop',
    })
    // For another workspace or another dev server: not ours.
    useReturnedFeedbackStore.getState().give({ workspace: '/elsewhere', feedback })
    useReturnedFeedbackStore.getState().give({ workspace: WS, feedback: { ...feedback, where: 'http://localhost:3000/' } })
    useReturnedFeedbackStore.getState().give({ workspace: WS, feedback })
    const { frameWindow, commands, onSendComments } = await renderView()
    expect(await screen.findByText('Make this larger')).toBeTruthy()
    expect(screen.getByText('1 comment')).toBeTruthy()
    expect(useReturnedFeedbackStore.getState().items).toHaveLength(2)
    // The page pins it once loaded.
    fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
    await waitFor(() => expect(commands.some((c) => c.type === 'pins' && Array.isArray(c.pins) && c.pins.length === 1)).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: /Send to agent/ }))
    expect((onSendComments.mock.calls[0][0] as DesignFeedback).items).toEqual(feedback.items)
    useReturnedFeedbackStore.setState({ items: [] })
  })

  it('places dev-server source paths (React 19) in the workspace', async () => {
    workspaceFiles = [{ path: 'web/src/Pricing.tsx', mtime: 0 }, { path: 'web/src/main.tsx', mtime: 0 }]
    const { frameWindow, onSendComments } = await renderView()
    await addComment(frameWindow, 'Bigger', { ...element, source: { file: '/src/Pricing.tsx', line: 42, component: 'Pricing' } })
    fireEvent.click(screen.getByRole('button', { name: /Send to agent/ }))
    expect((onSendComments.mock.calls[0][0] as DesignFeedback).items[0].source).toBe('@web/src/Pricing.tsx#L42-L71')
  })

  it('asks for the file path for workspace file previews', async () => {
    const { iframe } = await renderView({ kind: 'file', path: 'designs/landing.html' })
    expect(previewBodies[0]).toEqual({ workspace: WS, path: 'designs/landing.html' })
    expect(iframe.getAttribute('src')).toBe(`${ORIGIN}/designs/landing.html`)
  })

  describe('address bar', () => {
    it('opens a workspace file typed in a dev-server tab in its own tab', async () => {
      const { onOpenTarget } = await renderView()
      enterAddress('./web/.preview/index.html')
      await waitFor(() => expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'file', path: 'web/.preview/index.html' }))
      expect(previewBodies.at(-1)).toEqual({ workspace: WS, path: 'web/.preview/index.html' })
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('opens a pasted full path inside the workspace as a file', async () => {
      const { onOpenTarget } = await renderView()
      enterAddress(`${WS}/docs/mockup.html`)
      await waitFor(() => expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'file', path: 'docs/mockup.html' }))
    })

    it('reports a missing file in place without opening a tab', async () => {
      missingPaths.add('nope.html')
      const { onOpenTarget } = await renderView()
      enterAddress('nope.html')
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain("'nope.html' is not a file in the workspace. Start with / for a page on localhost:5173.")
      expect(onOpenTarget).not.toHaveBeenCalled()
    })

    it('says in place that public sites are not shown, without opening them', async () => {
      const { onOpenTarget } = await renderView()
      enterAddress('https://example.com/docs')
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toContain('The Preview tab shows servers on this computer (localhost, 127.0.0.1) and workspace files, not public sites such as example.com. Open it in your browser instead.')
      expect(onOpenTarget).not.toHaveBeenCalled()
      expect(previewBodies).toHaveLength(1)
      // Nothing to retry: the address was wrong. Editing it clears the message.
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
      fireEvent.change(screen.getByRole('textbox', { name: 'Preview address' }), { target: { value: 'localhost:3000' } })
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('falls back to the dev server for a full path that is not a workspace file', async () => {
      missingPaths.add('settings')
      const { frameWindow, commands, onOpenTarget } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      enterAddress(`${WS}/settings`)
      await waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ type: 'navigate', path: `${WS}/settings` })))
      expect(onOpenTarget).not.toHaveBeenCalled()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('keeps rooted paths and other local servers working as before', async () => {
      const { frameWindow, commands, onOpenTarget } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      enterAddress('/about')
      await waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ type: 'navigate', path: '/about' })))
      enterAddress('localhost:3000')
      await waitFor(() => expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'url', url: 'localhost:3000' }))
      expect(previewBodies.filter((b) => 'path' in b)).toHaveLength(0)
    })

    it('suggests recent addresses and the workspace\'s pages when the field is focused', async () => {
      localStorage.setItem(`oa-preview-recent-urls:${WS}`, JSON.stringify(['http://localhost:3000/admin']))
      workspacePages = ['index.html', 'docs/mockup.html']
      const { onOpenTarget } = await renderView()
      const address = screen.getByRole('textbox', { name: 'Preview address' })
      expect(screen.queryByRole('listbox')).toBeNull()
      fireEvent.focus(address)
      const list = await screen.findByRole('listbox', { name: 'Suggested addresses' })
      await waitFor(() => expect(Array.from(list.querySelectorAll('[role="option"]')).map((o) => o.getAttribute('aria-label'))).toEqual(['localhost:3000/admin', 'index.html', 'docs/mockup.html']))
      expect(list.textContent).toContain('Recent')
      expect(list.textContent).toContain('Pages in this workspace')

      fireEvent.click(screen.getByRole('option', { name: 'docs/mockup.html' }))
      await waitFor(() => expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'file', path: 'docs/mockup.html' }))
      expect(screen.queryByRole('listbox')).toBeNull()
    })

    it('puts the pages this session mentioned first, by name with their folder apart', async () => {
      useAgentStore.setState({
        _workspace: WS,
        leadName: 'code',
        agentStreams: { code: { blocks: [{ id: 't1', type: 'text', content: 'Open [the mockup](.agents/plans/p/mockup.html).' }], currentBlocks: [] } as unknown as AgentStream },
      })
      try {
        // The server lists it too (an ignored folder): it shows once, as mentioned.
        workspacePages = ['.agents/plans/p/mockup.html', 'index.html']
        await renderView()
        fireEvent.focus(screen.getByRole('textbox', { name: 'Preview address' }))
        const list = await screen.findByRole('listbox', { name: 'Suggested addresses' })
        await waitFor(() => expect(Array.from(list.querySelectorAll('[role="option"]')).map((o) => o.getAttribute('aria-label'))).toEqual(['.agents/plans/p/mockup.html', 'index.html']))
        expect(list.textContent).toContain('Mentioned in this session')
        expect(screen.getByRole('option', { name: '.agents/plans/p/mockup.html' }).textContent).toBe('mockup.html.agents/plans/p/')
      } finally {
        useAgentStore.setState({ _workspace: null, leadName: null, agentStreams: {} })
      }
    })

    it('filters the suggestions while typing, and chooses with the arrow keys and Enter', async () => {
      localStorage.setItem(`oa-preview-recent-urls:${WS}`, JSON.stringify(['http://localhost:3000/admin']))
      workspacePages = ['index.html', 'docs/mockup.html']
      const { onOpenTarget } = await renderView()
      const address = screen.getByRole('textbox', { name: 'Preview address' })
      fireEvent.focus(address)
      await screen.findByRole('option', { name: 'index.html' })
      fireEvent.change(address, { target: { value: 'admin' } })
      await waitFor(() => expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual(['localhost:3000/admin']))
      fireEvent.keyDown(address, { key: 'ArrowDown' })
      expect(screen.getByRole('option', { name: 'localhost:3000/admin' }).getAttribute('aria-selected')).toBe('true')
      expect(address.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'localhost:3000/admin' }).id)
      // Enter submits the field's form (happy-dom does not do that from a key press).
      fireEvent.submit(address.closest('form') as HTMLFormElement)
      await waitFor(() => expect(onOpenTarget).toHaveBeenCalledWith({ kind: 'url', url: 'http://localhost:3000/admin' }))
    })

    it('remembers a page typed on the tab\'s own server among the recent addresses', async () => {
      const { frameWindow, commands } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      enterAddress('/about')
      await waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ type: 'navigate', path: '/about' })))
      expect(JSON.parse(localStorage.getItem(`oa-preview-recent-urls:${WS}`) ?? '[]')).toContain('http://localhost:5173/about')
    })

    it('on a phone, opens the suggestions upward from the pill in thumb-sized rows', async () => {
      isMobile = true
      workspacePages = ['index.html']
      await renderView()
      fireEvent.focus(screen.getByRole('textbox', { name: 'Preview address' }))
      const option = await screen.findByRole('option', { name: 'index.html' })
      expect(option.className).toContain('min-h-11')
      expect(screen.getByRole('listbox').className).toContain('bottom-full')
    })

    it('navigates in place when a file tab is given another workspace file', async () => {
      const { frameWindow, commands, onOpenTarget } = await renderView({ kind: 'file', path: 'designs/landing.html' })
      fromPage(frameWindow, { type: 'ready', path: '/designs/landing.html', title: 'Landing', status: 'ok' })
      enterAddress(`${WS}/designs/pricing.html`)
      await waitFor(() => expect(commands).toContainEqual(expect.objectContaining({ type: 'navigate', path: '/designs/pricing.html' })))
      expect(onOpenTarget).not.toHaveBeenCalled()
    })
  })

  it('explains that a browser on another device cannot preview', async () => {
    ;(window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__ = 'http://192.168.1.20:4082'
    const queryClient = new QueryClient()
    render(
      <QueryClientProvider client={queryClient}>
        <PreviewTabView workspace={WS} tabId="preview:1" target={{ kind: 'url', url: 'http://localhost:5173' }} navKey={0} />
      </QueryClientProvider>,
    )
    expect(screen.getByText("The Preview tab isn't available here")).toBeTruthy()
    expect(document.querySelector('iframe')).toBeNull()
    expect(previewBodies).toHaveLength(0)
  })

  it('frames the native relay when the app is connected to a remote server', async () => {
    ;(window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__ = 'http://192.168.1.20:4082'
    ;(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
    renderWithQuery(<PreviewTabView workspace={WS} tabId="preview:1" target={{ kind: 'url', url: 'http://localhost:5173/pricing' }} navKey={0} />)
    const iframe = await waitFor(() => {
      const el = document.querySelector('iframe')
      if (!el) throw new Error('no iframe yet')
      return el
    })
    expect(iframe.getAttribute('src')).toBe(`${RELAY_ORIGIN}/pricing`)
    expect(invokeMock).toHaveBeenCalledWith('preview_relay_open', { previewId: 'p1', port: 52011 })
    const openInBrowser = screen.getByRole('button', { name: /Open in your browser/ }) as HTMLButtonElement
    expect(openInBrowser.disabled).toBe(true)
  })

  it('shows why the relay could not open', async () => {
    ;(window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__ = 'http://192.168.1.20:4082'
    ;(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
    relayError = "Previews on this device need this server's access key."
    renderWithQuery(<PreviewTabView workspace={WS} tabId="preview:1" target={{ kind: 'url', url: 'http://localhost:5173' }} navKey={0} />)
    expect((await screen.findByRole('alert')).textContent).toContain("need this server's access key")
    expect(document.querySelector('iframe')).toBeNull()
  })

  describe('through the relay, when a connection cannot be tunnelled', () => {
    beforeEach(() => {
      ;(window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__ = 'http://192.168.1.20:4082'
      ;(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
    })

    it('shows the reason the relay page gives, with Retry, and loads the page afresh on Retry', async () => {
      const { iframe, frameWindow } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' }, RELAY_ORIGIN)
      expect(screen.queryByRole('alert')).toBeNull()

      fromPage(frameWindow, { type: 'relay-error', message: 'The server has no such preview, or is too old to share previews with this device (404). Update the server, then retry.' }, RELAY_ORIGIN)
      expect(screen.getByRole('alert').textContent).toContain('The server has no such preview')
      // The relay's page has no preview script; that is not the news here.
      expect(screen.queryByText(/did not load the OpenAgentd page script/)).toBeNull()

      const opens = previewBodies.length
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      await waitFor(() => expect(previewBodies.length).toBe(opens + 1))
      // A fresh frame, not a message to a page that cannot hear it.
      await waitFor(() => expect(document.querySelector('iframe')).not.toBe(iframe))
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('ignores a reason from another origin, or with no text', async () => {
      const { frameWindow } = await renderView()
      fromPage(frameWindow, { type: 'relay-error', message: 'Not from the relay' }, 'http://127.0.0.1:9')
      fromPage(frameWindow, { type: 'relay-error' }, RELAY_ORIGIN)
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  describe('when the app comes back', () => {
    const comeBack = () => act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    const hellos = (commands: Record<string, unknown>[]) => commands.filter((c) => c.type === 'hello').length
    // The view waits 0.8 s for a loaded page to answer and 2.5 s for a page it
    // asked again. The tests run those waits early instead of sitting them out.
    let timers: ReturnType<typeof useSkippableTimers>
    beforeEach(() => { timers = useSkippableTimers({ atLeast: 500 }) })
    afterEach(() => timers.restore())
    /** Lets `ms` of the view's waits pass, and what they start settle. */
    const pass = async (ms: number) => {
      await act(async () => { timers.skip(ms) })
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    }

    it('checks the listener again and leaves a page that still answers alone', async () => {
      const { iframe, frameWindow, commands } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      const opens = previewBodies.length
      const asked = hellos(commands)

      comeBack()
      await waitFor(() => expect(previewBodies.length).toBe(opens + 1))
      await waitFor(() => expect(hellos(commands)).toBe(asked + 1))
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      await pass(3000)
      expect(document.querySelector('iframe')).toBe(iframe)
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('loads the page afresh, once, when it no longer answers', async () => {
      const { iframe, frameWindow, commands } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing?plan=pro', title: 'Pricing', status: 'ok' })
      const asked = hellos(commands)

      comeBack()
      await waitFor(() => expect(hellos(commands)).toBe(asked + 1))
      await pass(3000)
      const fresh = await waitFor(() => {
        const el = document.querySelector('iframe')
        if (!el || el === iframe) throw new Error('not reloaded yet')
        return el
      })
      // Where the person was, not where the tab first opened.
      expect(fresh.getAttribute('src')).toBe(`${ORIGIN}/pricing?plan=pro`)
      await pass(3000)
      expect(document.querySelector('iframe')).toBe(fresh)
    })

    it('leaves a page without the preview script alone: it could not answer before either', async () => {
      const { iframe } = await renderView()
      await pass(1000)
      expect(screen.getByText(/did not load the OpenAgentd page script/)).toBeTruthy()
      const opens = previewBodies.length

      comeBack()
      await waitFor(() => expect(previewBodies.length).toBe(opens + 1))
      await pass(3000)
      expect(document.querySelector('iframe')).toBe(iframe)
    })

    it('follows a relay that had to move to another port', async () => {
      ;(window as { __OAD_API_BASE_URL__?: string }).__OAD_API_BASE_URL__ = 'http://192.168.1.20:4082'
      ;(window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {}
      const { iframe, frameWindow } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' }, RELAY_ORIGIN)

      relayOrigin = MOVED_RELAY_ORIGIN
      comeBack()
      const fresh = await waitFor(() => {
        const el = document.querySelector('iframe')
        if (!el || el === iframe) throw new Error('not reloaded yet')
        return el
      })
      expect(fresh.getAttribute('src')).toBe(`${MOVED_RELAY_ORIGIN}/pricing`)
    })

    it('does nothing while the app is still hidden, or for a tab that never loaded', async () => {
      const { frameWindow } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      const opens = previewBodies.length
      const visibility = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      try {
        comeBack()
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(previewBodies.length).toBe(opens)
      } finally {
        if (visibility) Object.defineProperty(document, 'visibilityState', visibility)
        else delete (document as { visibilityState?: string }).visibilityState
      }
    })

    it('checks again when the network returns', async () => {
      const { frameWindow } = await renderView()
      fromPage(frameWindow, { type: 'ready', path: '/pricing', title: 'Pricing', status: 'ok' })
      const opens = previewBodies.length
      act(() => { window.dispatchEvent(new Event('online')) })
      await waitFor(() => expect(previewBodies.length).toBe(opens + 1))
    })
  })
})
