import { beforeEach, describe, expect, it } from 'bun:test'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'

import type { WebSearchSettings, WebSearchSource } from '@/api/client'
import { WebSearchSettingsPage } from '@/components/settings/pages/settings.web_search'
import { TestOutcome } from '@/components/settings/pages/web-search/SourceList'
import { ToastStack } from '@/components/ToastStack'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { renderWithQuery, testQueryClient } from '@/__tests__/helpers/settings/query'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()
let sent: { method: string; path: string; body: unknown }[] = []

beforeEach(() => {
  sent = []
})

const URL_ = 'http://localhost/api/settings/web-search'
const NO_KEY = { saved: false, hint: null, env_pinned: false }

type State = {
  order: string[]
  models: Record<string, string>
  keys: Record<'exa' | 'firecrawl' | 'treg', typeof NO_KEY | { saved: true; hint: string; env_pinned: boolean }>
  connected: string[]
  cooling?: Record<string, WebSearchSource['cooling']>
}

const LABELS: Record<string, string> = { free: 'Free search', exa: 'Exa', firecrawl: 'Firecrawl', treg: 'treg', codex: 'ChatGPT search', anthropic: 'Claude search' }
const PROVIDER_LABELS: Record<string, string> = { codex: 'OpenAI Codex', anthropic: 'Anthropic' }

/** The server's answer for `st`, built the way the API builds it. */
function view(st: State): WebSearchSettings {
  const ids = ['free', 'exa', 'firecrawl', 'treg', 'codex', 'anthropic']
  const sorted = [...st.order, ...ids.filter((id) => !st.order.includes(id))]
  const sources: WebSearchSource[] = sorted.map((id) => {
    const kind = id === 'free' ? 'free' : id === 'exa' || id === 'firecrawl' || id === 'treg' ? 'key' : 'provider'
    const available = kind === 'free' || (kind === 'key' ? st.keys[id as 'exa'].saved : st.connected.includes(id))
    const s: WebSearchSource = { id, label: LABELS[id], kind, available, enabled: st.order.includes(id), cooling: st.cooling?.[id] ?? null }
    if (kind === 'provider') Object.assign(s, { provider_label: PROVIDER_LABELS[id], model: st.models[id] ?? null })
    if (kind === 'key') s.key = st.keys[id as 'exa']
    return s
  })
  return { order: st.order, models: st.models, sources, keys: st.keys, no_search_providers: [] }
}

function backend(start: Partial<State> = {}) {
  const st: State = { order: ['free'], models: {}, keys: { exa: NO_KEY, firecrawl: NO_KEY, treg: NO_KEY }, connected: [], ...start }
  server.use(
    http.get(URL_, () => HttpResponse.json(view(st))),
    http.put(URL_, async ({ request }) => {
      const body = (await request.json()) as { order?: string[]; models?: Record<string, string> }
      sent.push({ method: 'PUT', path: '', body })
      if (body.models) Object.assign(st.models, body.models)
      if (body.order) st.order = body.order
      return HttpResponse.json(view(st))
    }),
    http.put(`${URL_}/keys/:service`, async ({ request, params }) => {
      const body = (await request.json()) as { api_key: string }
      const service = String(params.service) as 'exa' | 'firecrawl' | 'treg'
      sent.push({ method: 'PUT', path: `keys/${service}`, body })
      const key = body.api_key ? { saved: true as const, hint: `…${body.api_key.slice(-4)}`, env_pinned: false } : NO_KEY
      st.keys = { ...st.keys, [service]: key }
      if (key.saved && !st.order.includes(service)) st.order.splice(Math.max(0, st.order.indexOf('free')), 0, service)
      if (!key.saved) st.order = st.order.filter((id) => id !== service)
      return HttpResponse.json(key)
    }),
    http.post(`${URL_}/test`, async ({ request }) => {
      const body = (await request.json()) as { api_key?: string }
      sent.push({ method: 'POST', path: 'test', body })
      if (body.api_key === 'bad-key') {
        return HttpResponse.json({ ok: false, count: 0, latency_ms: 120, error: 'Exa rejected the API key (HTTP 401)', results: [] })
      }
      return HttpResponse.json({ ok: true, count: 5, latency_ms: 800, error: null, results: [] })
    }),
    http.get('http://localhost/api/agents/registry', () =>
      HttpResponse.json({
        agents: [], skills: [], tools: [],
        models: [
          { id: 'codex:gpt-5.4-mini', provider: 'codex', model: 'gpt-5.4-mini', vision: true },
          { id: 'deepseek:session', provider: 'deepseek', model: 'chat', vision: false },
        ],
      }),
    ),
  )
  return st
}

function renderPage() {
  return renderWithQuery(
    <>
      <WebSearchSettingsPage />
      <ToastStack />
    </>,
    testQueryClient({}, { retry: false }),
  )
}

/** Labels of the numbered rows, top to bottom. */
const orderShown = () =>
  within(screen.getByRole('list', { name: 'Search order' }))
    .getAllByRole('listitem')
    .map((li) => li.getAttribute('data-source'))

const handle = (label: string) => screen.getByRole('button', { name: `Drag to reorder ${label}` })
const EXA_KEY = { saved: true as const, hint: '…abcd', env_pinned: false }

describe('WebSearchSettingsPage', () => {
  it('names Model providers for a model to connect, and opens it', async () => {
    backend()
    useSettingsStore.setState({ open: true, section: 'web_search', selectedName: null, dirtyDrafts: {}, pendingNavigation: null })
    renderPage()
    const row = await screen.findByText(/to search with its built-in search/)
    const link = within(row).getByRole('button', { name: 'Model providers' })
    fireEvent.click(link)
    expect(useSettingsStore.getState().section).toBe('models')
  })

  it('with no setup lists only the free search, which cannot be turned off', async () => {
    backend()
    renderPage()
    expect(await screen.findByText('Only the free search is set up')).toBeTruthy()
    expect(orderShown()).toEqual(['free'])
    expect(screen.queryByRole('button', { name: /Drag to reorder/ })).toBeNull()
    expect((screen.getByRole('switch', { name: 'Use Free search' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('list', { name: 'Turned off' })).toBeNull()
  })

  it('tests a typed key, saves it, and Exa joins the order above the free search', async () => {
    backend()
    renderPage()
    const input = await screen.findByLabelText('Exa API key')
    const form = input.closest('form') as HTMLElement

    fireEvent.change(input, { target: { value: 'bad-key' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Test' }))
    // What failed and what to do, in one line; the service's words behind Details.
    expect(await screen.findByText("The test search failed. Check the key, then test again.")).toBeTruthy()
    expect(screen.queryByText(/Exa rejected the API key/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from the test search' }))
    expect(screen.getByText(/Exa rejected the API key \(HTTP 401\)/)).toBeTruthy()

    fireEvent.change(input, { target: { value: 'exa-good-key-9f3a' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Exa key saved')).toBeTruthy()
    expect(sent.at(-1)).toEqual({ method: 'PUT', path: 'keys/exa', body: { api_key: 'exa-good-key-9f3a' } })
    await waitFor(() => expect(orderShown()).toEqual(['exa', 'free']))
    expect(await screen.findByText(/Saved key …9f3a/)).toBeTruthy()
  })

  it('saves a treg key, which joins the order above the free search', async () => {
    backend()
    renderPage()
    const input = await screen.findByLabelText('treg API key')
    const form = input.closest('form') as HTMLElement
    fireEvent.change(input, { target: { value: 'treg-key-7f2c' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('treg key saved')).toBeTruthy()
    expect(sent.at(-1)).toEqual({ method: 'PUT', path: 'keys/treg', body: { api_key: 'treg-key-7f2c' } })
    await waitFor(() => expect(orderShown()).toEqual(['treg', 'free']))
    expect(await screen.findByText(/Saved key …7f2c/)).toBeTruthy()
  })

  it('the treg row discloses the per-search cap the server sets', async () => {
    backend()
    renderPage()
    const form = (await screen.findByLabelText('treg API key')).closest('form') as HTMLElement
    expect(within(form).getByText(/capped at \$0\.25/)).toBeTruthy()
  })

  it('an older server that has no treg key shows only the key rows it knows', async () => {
    // A server from before treg answers without a treg key entry or source.
    const older = {
      order: ['free'],
      models: {},
      sources: [
        { id: 'free', label: 'Free search', kind: 'free', available: true, enabled: true, cooling: null },
        { id: 'exa', label: 'Exa', kind: 'key', available: false, enabled: false, cooling: null, key: NO_KEY },
        { id: 'firecrawl', label: 'Firecrawl', kind: 'key', available: false, enabled: false, cooling: null, key: NO_KEY },
      ],
      keys: { exa: NO_KEY, firecrawl: NO_KEY },
      no_search_providers: [],
    } as unknown as WebSearchSettings
    server.use(http.get(URL_, () => HttpResponse.json(older)))
    renderPage()
    expect(await screen.findByLabelText('Exa API key')).toBeTruthy()
    expect(screen.getByLabelText('Firecrawl API key')).toBeTruthy()
    expect(screen.queryByLabelText('treg API key')).toBeNull()
    expect(screen.queryByText(/capped at/)).toBeNull()
  })

  it('a test that works says what it found, with no dash', () => {
    render(<TestOutcome result={{ ok: true, count: 3, latency_ms: 420, error: null, results: [] }} />)
    expect(screen.getByRole('status').textContent).toBe('✓ Works: 3 results in 0.4 s')
  })

  it('reorders by dragging a row with the pointer', async () => {
    backend({ order: ['exa', 'free'], keys: { exa: EXA_KEY, firecrawl: NO_KEY, treg: NO_KEY } })
    renderPage()
    await waitFor(() => expect(orderShown()).toEqual(['exa', 'free']))
    // Rows 40px tall: Exa at 0–40, Free at 40–80.
    for (const li of within(screen.getByRole('list', { name: 'Search order' })).getAllByRole('listitem')) {
      const top = li.getAttribute('data-source') === 'exa' ? 0 : 40
      li.getBoundingClientRect = () => ({ top, height: 40, bottom: top + 40, left: 0, right: 300, width: 300, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
    }
    const h = handle('Exa')
    fireEvent.pointerDown(h, { button: 0, pointerId: 1, clientY: 20 })
    // A real browser drops pointer capture once the row moves in the DOM, so
    // the move and the release arrive elsewhere: they are followed on the document.
    fireEvent.pointerMove(document, { pointerId: 1, clientY: 75 })
    expect(orderShown()).toEqual(['free', 'exa'])
    expect(sent).toEqual([])
    fireEvent.pointerUp(document.body, { pointerId: 1, clientY: 75 })
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { order: ['free', 'exa'] } }))
  })

  it('reorders from the keyboard on the drag handle', async () => {
    backend({ order: ['exa', 'free'], keys: { exa: EXA_KEY, firecrawl: NO_KEY, treg: NO_KEY } })
    renderPage()
    await waitFor(() => expect(orderShown()).toEqual(['exa', 'free']))
    act(() => handle('Exa').focus())
    fireEvent.keyDown(handle('Exa'), { key: ' ' })
    expect(await screen.findByText(/Picked up Exa, position 1 of 2/)).toBeTruthy()
    fireEvent.keyDown(handle('Exa'), { key: 'ArrowDown' })
    expect(orderShown()).toEqual(['free', 'exa'])
    fireEvent.keyDown(handle('Exa'), { key: ' ' })
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { order: ['free', 'exa'] } }))
    expect(screen.getByText(/Dropped. Exa, position 2 of 2/)).toBeTruthy()
  })

  it('Escape puts a lifted row back without saving', async () => {
    backend({ order: ['exa', 'free'], keys: { exa: EXA_KEY, firecrawl: NO_KEY, treg: NO_KEY } })
    renderPage()
    await waitFor(() => expect(orderShown()).toEqual(['exa', 'free']))
    act(() => handle('Exa').focus())
    fireEvent.keyDown(handle('Exa'), { key: 'Enter' })
    fireEvent.keyDown(handle('Exa'), { key: 'ArrowDown' })
    fireEvent.keyDown(handle('Exa'), { key: 'Escape' })
    expect(orderShown()).toEqual(['exa', 'free'])
    expect(sent).toEqual([])
  })

  it('keeps the dropped order on screen while the save is in flight, and puts it back if the save fails', async () => {
    backend({ order: ['exa', 'free'], keys: { exa: EXA_KEY, firecrawl: NO_KEY, treg: NO_KEY } })
    let release: (ok: boolean) => void = () => {}
    server.use(
      http.put(URL_, async ({ request }) => {
        sent.push({ method: 'PUT', path: '', body: await request.json() })
        const ok = await new Promise<boolean>((resolve) => (release = resolve))
        return ok ? HttpResponse.json({}) : HttpResponse.json({ detail: 'disk full' }, { status: 500 })
      }),
    )
    renderPage()
    await waitFor(() => expect(orderShown()).toEqual(['exa', 'free']))
    act(() => handle('Exa').focus())
    fireEvent.keyDown(handle('Exa'), { key: ' ' })
    fireEvent.keyDown(handle('Exa'), { key: 'ArrowDown' })
    fireEvent.keyDown(handle('Exa'), { key: ' ' })
    await waitFor(() => expect(sent.at(-1)?.body).toEqual({ order: ['free', 'exa'] }))
    // In flight: no snap back to the old order.
    expect(orderShown()).toEqual(['free', 'exa'])
    await act(async () => release(false))
    expect(await screen.findByText("Couldn't save web search settings")).toBeTruthy()
    await waitFor(() => expect(orderShown()).toEqual(['exa', 'free']))
  })

  it('turns a source off and back on', async () => {
    backend({ order: ['exa', 'free'], keys: { exa: EXA_KEY, firecrawl: NO_KEY, treg: NO_KEY } })
    renderPage()
    fireEvent.click(await screen.findByRole('switch', { name: 'Use Free search' }))
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { order: ['exa'] } }))
    const off = await screen.findByRole('list', { name: 'Turned off' })
    fireEvent.click(within(off).getByRole('switch', { name: 'Use Free search' }))
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { order: ['exa', 'free'] } }))
  })

  it('a connected model turns on once the model that searches is chosen', async () => {
    backend({ connected: ['codex'] })
    renderPage()
    const off = await screen.findByRole('list', { name: 'Turned off' })
    expect(within(off).getByText('ChatGPT search')).toBeTruthy()
    fireEvent.click(within(off).getByRole('switch', { name: 'Use ChatGPT search' }))
    const combo = await screen.findByLabelText('Model for ChatGPT search')
    expect(sent).toEqual([])
    fireEvent.focus(combo)
    expect(await screen.findByText(/gpt-5\.4-mini/)).toBeTruthy()
    expect(screen.queryByText(/deepseek/)).toBeNull()
    fireEvent.change(combo, { target: { value: 'codex:gpt-5.4-mini' } })
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { models: { codex: 'gpt-5.4-mini' }, order: ['free', 'codex'] } }))
    await waitFor(() => expect(orderShown()).toEqual(['free', 'codex']))
    expect(screen.getByText(/gpt-5\.4-mini · uses your ChatGPT plan's limits/)).toBeTruthy()
  })

  it('shows a source that is cooling down and lists models that are not connected', async () => {
    backend({
      order: ['exa', 'free'],
      keys: { exa: EXA_KEY, firecrawl: NO_KEY, treg: NO_KEY },
      cooling: { exa: { reason: 'Exa account is out of credits (HTTP 402)', retry_in_s: 480 } },
    })
    renderPage()
    expect(await screen.findByText('Skipped for 8 min')).toBeTruthy()
    expect(screen.getByText('Exa account is out of credits (HTTP 402)')).toBeTruthy()
    expect(screen.getByText('OpenAI Codex or Anthropic')).toBeTruthy()
  })

  it('removes a saved key after asking, which takes its service out of the order', async () => {
    backend({ order: ['firecrawl', 'free'], keys: { exa: NO_KEY, firecrawl: { saved: true, hint: '…abcd', env_pinned: false }, treg: NO_KEY } })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove key…' }))
    // Removing a provider key asks first; a search key once went at once.
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Remove the Firecrawl key?')).toBeTruthy()
    expect(sent.some((request) => request.path === 'keys/firecrawl')).toBe(false)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove key' }))
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: 'keys/firecrawl', body: { api_key: '' } }))
    await waitFor(() => expect(orderShown()).toEqual(['free']))
  })
})
