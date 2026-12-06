import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'

import type { WebSearchSettings } from '@/api/client'
import { WebSearchSettingsPage } from '@/components/settings/pages/settings.web_search'
import { ToastStack } from '@/components/ToastStack'
import { useToastStore } from '@/stores/useToastStore'

const server = setupServer()
let originalFetch: typeof fetch | undefined
let sent: { method: string; path: string; body: unknown }[] = []

beforeEach(() => {
  sent = []
  useToastStore.setState({ toasts: [] })
  server.listen()
  originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      return originalFetch?.(`http://localhost${input}`, init) ?? Promise.reject(new Error('fetch unavailable'))
    }
    return originalFetch?.(input, init) ?? Promise.reject(new Error('fetch unavailable'))
  }) as typeof fetch
})

afterEach(() => {
  server.resetHandlers()
  useToastStore.setState({ toasts: [] })
  if (originalFetch) globalThis.fetch = originalFetch
  originalFetch = undefined
  server.close()
})

const URL_ = 'http://localhost/api/settings/web-search'
const NO_KEY = { saved: false, hint: null, env_pinned: false }

function backend(start: Partial<WebSearchSettings> = {}) {
  let current: WebSearchSettings = {
    source: 'free',
    model: '',
    fallback: true,
    keys: { exa: NO_KEY, firecrawl: NO_KEY },
    model_providers: [{ id: 'openai', label: 'OpenAI' }, { id: 'anthropic', label: 'Anthropic' }, { id: 'googlegenai', label: 'Gemini' }],
    ...start,
  }
  server.use(
    http.get(URL_, () => HttpResponse.json(current)),
    http.put(URL_, async ({ request }) => {
      const body = (await request.json()) as Partial<WebSearchSettings>
      sent.push({ method: 'PUT', path: '', body })
      current = { ...current, ...body }
      return HttpResponse.json(current)
    }),
    http.put(`${URL_}/keys/:service`, async ({ request, params }) => {
      const body = (await request.json()) as { api_key: string }
      sent.push({ method: 'PUT', path: `keys/${String(params.service)}`, body })
      const key = body.api_key ? { saved: true, hint: `…${body.api_key.slice(-4)}`, env_pinned: false } : NO_KEY
      current = { ...current, keys: { ...current.keys, [String(params.service)]: key } }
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
          { id: 'openai:gpt-5-mini', provider: 'openai', model: 'gpt-5-mini', vision: true },
          { id: 'deepseek:chat', provider: 'deepseek', model: 'chat', vision: false },
        ],
      }),
    ),
  )
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <WebSearchSettingsPage />
      <ToastStack />
    </QueryClientProvider>,
  )
}

const radio = (name: string) => screen.getByRole('radio', { name })

describe('WebSearchSettingsPage', () => {
  it('starts on the free search with no key fields', async () => {
    backend()
    renderPage()
    expect(await screen.findByRole('heading', { name: 'Web search' })).toBeTruthy()
    await waitFor(() => expect(radio('Free').getAttribute('aria-checked')).toBe('true'))
    expect(screen.queryByLabelText('Exa API key')).toBeNull()
    expect(screen.queryByText('Fall back to free search')).toBeNull()
  })

  it('switches to Exa, tests a typed key, saves it and shows only its last characters', async () => {
    backend()
    renderPage()
    fireEvent.click(await screen.findByRole('radio', { name: 'Exa' }))
    await waitFor(() => expect(sent[0]).toEqual({ method: 'PUT', path: '', body: { source: 'exa' } }))
    expect(await screen.findByText('No key saved yet')).toBeTruthy()
    const input = await screen.findByLabelText('Exa API key')

    fireEvent.change(input, { target: { value: 'bad-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    expect(await screen.findByText(/Exa rejected the API key \(HTTP 401\)/)).toBeTruthy()

    fireEvent.change(input, { target: { value: 'exa-good-key-9f3a' } })
    fireEvent.click(screen.getByRole('button', { name: 'Test' }))
    expect(await screen.findByText(/Works — 5 results in 0\.8 s/)).toBeTruthy()
    expect(sent.at(-1)).toEqual({ method: 'POST', path: 'test', body: { source: 'exa', api_key: 'exa-good-key-9f3a' } })

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Exa key saved')).toBeTruthy()
    expect(sent.at(-1)).toEqual({ method: 'PUT', path: 'keys/exa', body: { api_key: 'exa-good-key-9f3a' } })
    expect((input as HTMLInputElement).value).toBe('')
    expect(await screen.findByText(/Saved key …9f3a/)).toBeTruthy()
    expect(screen.queryByText('No key saved yet')).toBeNull()
  })

  it('removes a saved key', async () => {
    backend({ source: 'firecrawl', keys: { exa: NO_KEY, firecrawl: { saved: true, hint: '…abcd', env_pinned: false } } })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Remove key' }))
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: 'keys/firecrawl', body: { api_key: '' } }))
    expect(await screen.findByText('No key saved yet')).toBeTruthy()
  })

  it('turns fallback off', async () => {
    backend({ source: 'exa', keys: { exa: { saved: true, hint: '…abcd', env_pinned: false }, firecrawl: NO_KEY } })
    renderPage()
    const row = (await screen.findByText('Fall back to free search')).closest('div') as HTMLElement
    const toggle = within(row.parentElement as HTMLElement).getByRole('switch')
    fireEvent.click(toggle)
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { fallback: false } }))
  })

  it('saves model search only once a model with built-in search is chosen', async () => {
    backend()
    renderPage()
    fireEvent.click(await screen.findByRole('radio', { name: 'Your model' }))
    expect(await screen.findByText('Choose a model')).toBeTruthy()
    expect(sent).toEqual([])
    const combo = await screen.findByLabelText('Model that searches')
    fireEvent.focus(combo)
    expect(await screen.findByText(/gpt-5-mini/)).toBeTruthy()
    expect(screen.queryByText(/deepseek/)).toBeNull()
    fireEvent.change(combo, { target: { value: 'openai:gpt-5-mini' } })
    await waitFor(() => expect(sent.at(-1)).toEqual({ method: 'PUT', path: '', body: { source: 'model', model: 'openai:gpt-5-mini' } }))
    await waitFor(() => expect(radio('Your model').getAttribute('aria-checked')).toBe('true'))
  })
})
