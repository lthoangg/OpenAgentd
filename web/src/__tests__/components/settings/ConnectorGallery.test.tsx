/**
 * Ready-made connectors on Settings → Connectors: only the ones not added
 * yet, the first four then "Show N more", each with the one button its
 * sign-in needs. Asserts on what renders and what is sent.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

import { ConnectorGallery, GALLERY_SHOWN } from '@/components/settings/ConnectorGallery'
import type { GalleryEntry, ServerStatus } from '@/api/client'

const server = setupServer()
let originalFetch: typeof fetch | undefined
let originalOpen: typeof window.open

beforeEach(() => {
  server.listen({ onUnhandledFrame: 'error' })
  originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    originalFetch!(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init)) as typeof fetch
  originalOpen = window.open
  window.open = (() => null) as unknown as typeof window.open
})

afterEach(() => {
  cleanup()
  server.resetHandlers()
  server.close()
  if (originalFetch) globalThis.fetch = originalFetch
  window.open = originalOpen
})

function status(over: Partial<ServerStatus> & { name: string }): ServerStatus {
  return {
    transport: 'http', enabled: true, state: 'ready', error: null, tool_names: ['a', 'b'], started_at: null,
    config: { transport: 'http', url: 'https://x.example/mcp', headers: {}, enabled: true },
    ...over,
  } as ServerStatus
}

const entry = (over: Partial<GalleryEntry> & { id: string; name: string }): GalleryEntry => ({
  type: 'connector', description: `${over.name} things.`, category: 'dev', url: `https://${over.id}.example/mcp`,
  auth: 'oauth', server: null, update_for: null, ...over,
})

const ENTRIES: GalleryEntry[] = [
  entry({ id: 'tldraw', name: 'tldraw', auth: 'none', example: 'Draw how a request moves through the API.' }),
  entry({ id: 'notion', name: 'Notion', category: 'work' }),
  entry({ id: 'sentry', name: 'Sentry', server: status({ name: 'sentry' }) }),
  entry({ id: 'keyed', name: 'Keyed', auth: { header: 'Authorization', template: 'Bearer {key}', key_url: 'https://keyed.example/tokens', key_label: 'Personal access token' } }),
  entry({ id: 'linear', name: 'Linear', category: 'work', update_for: 'linear-old', server: status({ name: 'linear-old' }) }),
  entry({ id: 'neon', name: 'Neon' }),
  entry({ id: 'canva', name: 'Canva', category: 'design' }),
]

function serveGallery(entries = ENTRIES) {
  server.use(http.get('http://localhost/api/mcp/gallery', () => HttpResponse.json({ source: 'cloud', entries })))
}

function renderGallery() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ConnectorGallery />
    </QueryClientProvider>,
  )
}

const row = (id: string) => document.querySelector(`[data-connector="${id}"]`) as HTMLElement

describe('ConnectorGallery', () => {
  it('lists the ones not added yet, four first, each with the button its sign-in needs', async () => {
    serveGallery()
    renderGallery()
    await screen.findByText('tldraw')
    expect(screen.getByRole('heading', { name: 'Add a connector 6' })).toBeTruthy()
    expect(row('sentry')).toBeNull()
    expect(document.querySelectorAll('[data-connector]').length).toBe(GALLERY_SHOWN)
    expect(within(row('tldraw')).getByRole('button', { name: 'Add' })).toBeTruthy()
    expect(within(row('tldraw')).getByText('Try: “Draw how a request moves through the API.”')).toBeTruthy()
    expect(within(row('notion')).getByRole('button', { name: 'Add and sign in' })).toBeTruthy()
    expect(within(row('keyed')).getByRole('button', { name: 'Add with key' })).toBeTruthy()
    expect(within(row('linear')).getByRole('button', { name: 'Update' })).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Show all 6' }))
    expect(row('canva')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Show all/ })).toBeNull()
  })

  it('shows the host each connector connects to, so a renamed entry cannot hide where it goes', async () => {
    serveGallery()
    renderGallery()
    await screen.findByText('tldraw')
    expect(within(row('tldraw')).getByText('tldraw.example')).toBeTruthy()
    expect(within(row('notion')).getByText('notion.example')).toBeTruthy()
  })

  it('filters by name, description or example, and offers Clear filter on no match', async () => {
    serveGallery()
    renderGallery()
    await screen.findByText('tldraw')
    await userEvent.type(screen.getByLabelText('Search connectors'), 'request moves')
    expect(document.querySelectorAll('[data-connector]').length).toBe(1)
    expect(row('tldraw')).toBeTruthy()
    await userEvent.type(screen.getByLabelText('Search connectors'), 'zzz')
    expect(screen.getByText('No ready-made connector has that name')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filter' }))
    expect(document.querySelectorAll('[data-connector]').length).toBe(GALLERY_SHOWN)
  })

  it('adds a free connector with Add, and clears the filter that found it', async () => {
    serveGallery()
    let enabled: string | null = null
    server.use(http.post('http://localhost/api/mcp/gallery/:id/enable', ({ params }) => {
      enabled = String(params.id)
      return HttpResponse.json(status({ name: 'tldraw' }), { status: 201 })
    }))
    renderGallery()
    await screen.findByText('tldraw')
    const filter = screen.getByRole('searchbox') as HTMLInputElement
    await userEvent.type(filter, 'tldraw')
    await userEvent.click(within(row('tldraw')).getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(enabled).toBe('tldraw'))
    await waitFor(() => expect(filter.value).toBe(''))
  })

  it('adds an account connector and starts its sign-in from one click', async () => {
    serveGallery()
    const calls: string[] = []
    server.use(
      http.post('http://localhost/api/mcp/gallery/notion/enable', () => {
        calls.push('enable')
        return HttpResponse.json(status({ name: 'notion', state: 'auth_required' }), { status: 201 })
      }),
      http.post('http://localhost/api/mcp/servers/notion/oauth/start', () => {
        calls.push('start')
        return HttpResponse.json({ status: 'done', server: status({ name: 'notion' }) })
      }),
    )
    renderGallery()
    await screen.findByText('Notion')
    await userEvent.click(within(row('notion')).getByRole('button', { name: 'Add and sign in' }))
    await waitFor(() => expect(calls).toEqual(['enable', 'start']))
  })

  it('keeps the row, waiting, while its sign-in runs, though the list now says it is added', async () => {
    let enabled = false
    let listedAfterAdd = 0
    server.use(
      http.get('http://localhost/api/mcp/gallery', () => {
        if (enabled) listedAfterAdd += 1
        return HttpResponse.json({
        source: 'cloud',
          entries: ENTRIES.map((e) => (e.id === 'notion' && enabled ? { ...e, server: status({ name: 'notion', state: 'auth_required' }) } : e)),
        })
      }),
      http.post('http://localhost/api/mcp/gallery/notion/enable', () => {
        enabled = true
        return HttpResponse.json(status({ name: 'notion', state: 'auth_required' }), { status: 201 })
      }),
      http.post('http://localhost/api/mcp/servers/notion/oauth/start', () =>
        HttpResponse.json({ status: 'sign_in', auth_url: 'https://notion.example/authorize', return: 'loopback' })),
      http.get('http://localhost/api/mcp/servers/notion/oauth/status', () => HttpResponse.json({ status: 'waiting' })),
    )
    renderGallery()
    await screen.findByText('Notion')
    await userEvent.click(within(row('notion')).getByRole('button', { name: 'Add and sign in' }))
    await within(row('notion')).findByText('Waiting for sign-in in your browser…')
    // The list came back saying Notion is added; its row stays, waiting.
    await waitFor(() => expect(listedAfterAdd).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 20))
    expect(within(row('notion')).getByRole('button', { name: 'Cancel' })).toBeTruthy()
  })

  it('takes a key in its own row and sends it only to enable', async () => {
    serveGallery()
    let sent: unknown = null
    server.use(http.post('http://localhost/api/mcp/gallery/keyed/enable', async ({ request }) => {
      sent = await request.json()
      return HttpResponse.json(status({ name: 'keyed' }), { status: 201 })
    }))
    renderGallery()
    await screen.findByText('Keyed')
    await userEvent.click(within(row('keyed')).getByRole('button', { name: 'Add with key' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    const keyed = within(row('keyed'))
    const field = keyed.getByLabelText('Personal access token')
    expect(document.activeElement).toBe(field)
    expect(field.getAttribute('type')).toBe('password')
    expect(keyed.getByRole('link', { name: 'Get a key' }).getAttribute('href')).toBe('https://keyed.example/tokens')
    expect((keyed.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.type(field, 'ghp_x')
    await userEvent.click(keyed.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(sent).toEqual({ key: 'ghp_x' }))
    await waitFor(() => expect(keyed.queryByLabelText('Personal access token')).toBeNull())
  })

  it('says under the field why a key was not taken, keeps it, and sends it again', async () => {
    serveGallery()
    let refused = true
    server.use(http.post('http://localhost/api/mcp/gallery/keyed/enable', () => (refused
      ? HttpResponse.json({ detail: 'Keyed refused this key.' }, { status: 422 })
      : HttpResponse.json(status({ name: 'keyed' }), { status: 201 }))))
    renderGallery()
    await screen.findByText('Keyed')
    const keyed = within(row('keyed'))
    await userEvent.click(keyed.getByRole('button', { name: 'Add with key' }))
    await userEvent.type(keyed.getByLabelText('Personal access token'), 'ghp_x{Enter}')
    const why = await keyed.findByRole('alert')
    expect(why.textContent).toContain('Keyed refused this key.')
    const field = keyed.getByLabelText('Personal access token') as HTMLInputElement
    expect(field.value).toBe('ghp_x')
    expect(field.getAttribute('aria-describedby')).toBe(why.id)
    refused = false
    await userEvent.click(keyed.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(keyed.queryByLabelText('Personal access token')).toBeNull())
  })

  for (const [how, leave] of [
    ['Cancel', () => userEvent.click(within(row('keyed')).getByRole('button', { name: 'Cancel' }))],
    ['Escape', () => userEvent.keyboard('{Escape}')],
  ] as const) {
    it(`${how} drops the typed key and gives the focus back to the row's button`, async () => {
      serveGallery()
      let outside = 0
      const count = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) outside += 1 }
      window.addEventListener('keydown', count)
      renderGallery()
      await screen.findByText('Keyed')
      const keyed = within(row('keyed'))
      await userEvent.click(keyed.getByRole('button', { name: 'Add with key' }))
      await userEvent.type(keyed.getByLabelText('Personal access token'), 'ghp_x')
      await leave()
      window.removeEventListener('keydown', count)
      expect(keyed.queryByLabelText('Personal access token')).toBeNull()
      const open = keyed.getByRole('button', { name: 'Add with key' })
      expect(document.activeElement).toBe(open)
      expect(outside).toBe(0) // Settings stays open
      await userEvent.click(open)
      expect((keyed.getByLabelText('Personal access token') as HTMLInputElement).value).toBe('')
    })
  }

  it('takes no room when every one is added', async () => {
    serveGallery([entry({ id: 'sentry', name: 'Sentry', server: status({ name: 'sentry' }) })])
    const { container } = renderGallery()
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading ready-made connectors' })).toBeNull())
    expect(container.textContent).toBe('')
  })

  it('says so when the list cannot be loaded, and loads it on Retry', async () => {
    let healthy = false
    server.use(http.get('http://localhost/api/mcp/gallery', () => (healthy
      ? HttpResponse.json({ source: 'cloud', entries: ENTRIES })
      : HttpResponse.json({ detail: 'boom' }, { status: 500 }))))
    renderGallery()

    expect((await screen.findByRole('alert')).textContent).toBe("Couldn't load ready-made connectors.")
    healthy = true
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('tldraw')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  // A server from before the gallery has nothing to offer and nothing to report.
  it('stays out of the way on a server that has no gallery', async () => {
    let asked = 0
    server.use(http.get('http://localhost/api/mcp/gallery', () => {
      asked += 1
      return HttpResponse.json({ detail: 'Not Found' }, { status: 404 })
    }))
    const { container } = renderGallery()
    await waitFor(() => expect(asked).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Loading ready-made connectors' })).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(container.textContent).toBe('')
  })
})
