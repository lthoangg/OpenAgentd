/**
 * SideQuestionsTabView — `/btw` side questions as a review-dock tab: every
 * exchange of the session in one list, newest last, with Copy and Stop per
 * answer and a Clear for the whole thread that asks in the shared dialog first.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { setApiBaseUrl } from '@/api/base-url'
import type { SideQuestion } from '@/api/types'
import { SideQuestionsTabView } from '@/components/WorkspacePanel/SideQuestionsTabView'
import { EMPTY_BTW, useBtwStore } from '@/stores/useBtwStore'

const S = 's1'
const BASE = '/api/agent/sessions/s1/btw'
const originalFetch = globalThis.fetch
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

type Call = { url: string; method: string }

const row = (id: string, answer: string, status: SideQuestion['status'] = 'done'): SideQuestion => ({
  id, session_id: S, question: `question ${id}`, answer, status, error: null, model: null, usage: null, created_at: '', updated_at: '',
})

let items: SideQuestion[] = []
let calls: Call[] = []

function installFetch() {
  calls = []
  globalThis.fetch = mock(async (...args: unknown[]) => {
    const [input, init] = args as [unknown, RequestInit | undefined]
    const call = { url: String(input), method: init?.method ?? 'GET' }
    calls.push(call)
    if (call.method === 'DELETE' || call.url.endsWith('/stop')) {
      if (call.method === 'DELETE') items = []
      return new Response(null, { status: 204 })
    }
    if (call.url.endsWith('/count')) return Response.json({ total: items.length })
    return Response.json({ items, total: items.length })
  }) as unknown as typeof fetch
}

function renderTab(active = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <SideQuestionsTabView sessionId={S} workspace="/w/repo" active={active} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  setApiBaseUrl('')
  useBtwStore.setState({ sessions: {} })
  items = [row('a', 'first answer'), row('b', 'second answer')]
  installFetch()
})

/** Delete side questions… lives in the ⋯ menu (rulebook 8: no bare Delete icon in a header). */
async function chooseDelete() {
  fireEvent.click(screen.getByRole('button', { name: 'More side question actions' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete side questions…' }))
}

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
})

describe('SideQuestionsTabView', () => {
  it('shows an image an answer names by its full path', async () => {
    items = [row('a', '![shot](/w/repo/out/a.png)')]
    renderTab()
    expect((await screen.findByAltText('shot')).getAttribute('src')).toBe('/api/agent/s1/media/out/a.png')
  })

  it('lists every side question of the session, oldest first', async () => {
    renderTab()
    expect(await screen.findByText('second answer')).toBeTruthy()
    const questions = screen.getAllByText(/^question /).map((el) => el.textContent)
    expect(questions).toEqual(['question a', 'question b'])
    expect(screen.getByText('first answer')).toBeTruthy()
  })

  // A phone's closed Review panel is parked beside the screen: scrollIntoView
  // on the newest exchange scrolled <body> sideways.
  it('scrolls its own list to the newest exchange and never calls scrollIntoView', async () => {
    const scrollIntoView = mock(() => {})
    const originalScrollIntoView = Element.prototype.scrollIntoView
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    Element.prototype.scrollIntoView = scrollIntoView
    HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
      const top = this.getAttribute('aria-label') === 'question b' ? 300 : 100
      return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) }
    }
    try {
      renderTab()
      await screen.findByText('second answer')
      const list = screen.getByRole('list').parentElement!
      await waitFor(() => expect(list.scrollTop).toBe(200))
      expect(scrollIntoView).not.toHaveBeenCalled()
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView
      HTMLElement.prototype.getBoundingClientRect = originalRect
    }
  })

  it('keeps a reading column that a maximized dock widens without going full width', async () => {
    renderTab()
    await screen.findByText('first answer')
    const list = screen.getByRole('list')
    expect(list.className).toContain('max-w-reading')
    expect(list.className).toContain('oa-reading')
    expect(list.className).not.toContain('max-w-none')
    expect(screen.getAllByRole('listitem')[0].className).toContain('oa-reading-measure')
  })

  it('loads the list without the panel above the composer being open', async () => {
    renderTab()
    await screen.findByText('first answer')
    expect(useBtwStore.getState().sessions[S]?.open ?? false).toBe(false)
    expect(calls.some((c) => c.method === 'GET' && c.url.startsWith(`${BASE}?`))).toBe(true)
  })

  it('does not fetch while the dock is closed', () => {
    renderTab(false)
    expect(calls).toHaveLength(0)
  })

  it('explains /btw when the session has none', async () => {
    items = []
    renderTab()
    expect(await screen.findByText('No side questions yet')).toBeTruthy()
  })

  // Rulebook 10: loading is a skeleton, not text, and not "No side questions yet".
  it('shows text lines named "Loading side questions" until the list arrives', () => {
    globalThis.fetch = mock(() => new Promise<Response>(() => {})) as unknown as typeof fetch
    const { container } = renderTab()

    const loading = screen.getByRole('status', { name: 'Loading side questions' })
    expect(loading.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThanOrEqual(3)
    expect(container.textContent).not.toContain('Loading side questions')
    expect(screen.queryByText('No side questions yet')).toBeNull()
  })

  it('swaps the skeleton for the list once it arrives', async () => {
    renderTab()
    expect(await screen.findByText('first answer')).toBeTruthy()
    expect(screen.queryByRole('status', { name: 'Loading side questions' })).toBeNull()
  })

  it('turns Delete off in the menu while there is nothing to delete', async () => {
    items = []
    renderTab()
    fireEvent.click(await screen.findByRole('button', { name: 'More side question actions' }))
    expect((await screen.findByRole('menuitem', { name: 'Delete side questions…' })).hasAttribute('disabled')).toBe(true)
  })

  it('keeps Delete in the ⋯ menu, never as a bare icon in the toolbar (rulebook 8)', async () => {
    renderTab()
    await screen.findByText('question a')
    expect(screen.queryByRole('button', { name: 'Delete side questions…' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More side question actions' }))
    expect(await screen.findByRole('menuitem', { name: 'Delete side questions…' })).toBeTruthy()
  })

  it('shows Thinking for the live answer, and its Stop stops it', async () => {
    items = []
    useBtwStore.setState({
      sessions: { [S]: { ...EMPTY_BTW, liveAnswer: { id: 'q1', question: 'live one', text: '', kind: 'streaming' } } },
    })
    renderTab()
    expect(screen.getByText('live one')).toBeTruthy()
    expect(screen.getByText('Thinking…')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === `${BASE}/q1/stop`)).toBe(true))
  })

  it('Copy writes that exchange’s raw answer', async () => {
    const writeText = mock(async (..._args: unknown[]) => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    items = [row('a', '**bold** answer'), row('b', 'plain answer')]
    renderTab()
    await screen.findByText('question a')
    fireEvent.click(screen.getAllByRole('button', { name: 'Copy response' })[0])
    expect(writeText).toHaveBeenCalledWith('**bold** answer')
  })

  it('Clear asks in a dialog first, and deletes only when confirmed', async () => {
    renderTab()
    await screen.findByText('second answer')
    // "…": the button opens a confirmation.
    await chooseDelete()

    expect(await screen.findByText('Delete all side questions?')).toBeTruthy()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Delete side questions' }))
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === BASE)).toBe(true))
    expect(await screen.findByText('No side questions yet')).toBeTruthy()
  })

  it('keeps every side question when the dialog is cancelled', async () => {
    renderTab()
    await screen.findByText('second answer')
    await chooseDelete()
    await screen.findByText('Delete all side questions?')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300))
    })

    expect(screen.queryByText('Delete all side questions?')).toBeNull()
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false)
    expect(screen.getByText('second answer')).toBeTruthy()
  })

  it('has no native title on its controls', async () => {
    renderTab()
    await screen.findByText('second answer')

    for (const button of screen.getAllByRole('button')) expect(button.hasAttribute('title')).toBe(false)
  })
})
