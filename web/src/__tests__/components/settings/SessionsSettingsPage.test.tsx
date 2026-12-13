/** Settings → Sessions: four small pages on one, under one save bar. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'


mock.module('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}))

mock.module('@/hooks/use-mobile', () => ({
  useIsMobile: () => false,
}))

import { SessionsSettingsPage } from '@/components/settings/pages/settings.sessions'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

const server = useSettingsServer()

const GOALS = { max_turns: 50, default_max_turns: 50, allow_questions: false, keep_going_default: true }
const TELEMETRY = { retention_days: 90, default_retention_days: 90, max_retention_days: 3650 }
const QUESTIONS = { on_no_reply: 'stop', reply_window_seconds: 240 }

/** Every PUT the page makes, by resource. */
let saved: string[] = []

function handlers() {
  const put = (name: string, current: object) =>
    http.put(`http://localhost/api/settings/${name}`, async ({ request }) => {
      saved.push(name)
      return HttpResponse.json({ ...current, ...((await request.json()) as object) })
    })
  return [
    http.get('http://localhost/api/settings/title-generation', () => HttpResponse.json({ enabled: true, model: 'codex:gpt-5.5-mini', update_after_compaction: false })),
    http.get('http://localhost/api/settings/summarization', () => HttpResponse.json({ prompt_token_threshold: null })),
    http.get('http://localhost/api/settings/goals', () => HttpResponse.json(GOALS)),
    http.get('http://localhost/api/settings/questions', () => HttpResponse.json(QUESTIONS)),
    http.get('http://localhost/api/settings/telemetry', () => HttpResponse.json(TELEMETRY)),
    http.get('http://localhost/api/agents/registry', () => HttpResponse.json({ agents: [], skills: [], tools: [], models: [{ id: 'codex:gpt-5.5-mini' }] })),
    put('title-generation', {}),
    put('summarization', {}),
    put('goals', GOALS),
    put('questions', QUESTIONS),
    put('telemetry', TELEMETRY),
  ]
}

beforeEach(() => {
  saved = []
  server.use(...handlers())
})

afterEach(cleanup)

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}><SessionsSettingsPage /></QueryClientProvider>)
}

describe('Settings → Sessions', () => {
  it('keeps the other parts when one cannot be read, and says which one failed', async () => {
    server.use(http.get('http://localhost/api/settings/goals', () => HttpResponse.json({ detail: 'goals are broken' }, { status: 500 })))
    renderPage()

    expect(await screen.findByText("Couldn't load Goals.")).toBeTruthy()
    // Titles, Summaries and History still load and can be changed.
    expect(await screen.findByRole('switch', { name: 'Name sessions automatically' })).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Keep usage history forever' })).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Keep going after approval' })).toBeNull()
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Titles', 'Summaries', 'Goals', 'Questions', 'History'])
  })

  it('says why Save is off when a summary field is wrong', async () => {
    renderPage()
    // Idle compaction is on by default; the percent row is visible.
    fireEvent.change(await screen.findByRole('spinbutton', { name: /Only once it is this full/ }), { target: { value: '150' } })
    expect(await screen.findByText('Fix how full an idle session must be to save.')).toBeTruthy()
  })

  it('holds its parts under their headings, in order', async () => {
    renderPage()

    await screen.findByRole('switch', { name: 'Keep going after approval' })
    expect(screen.getByRole('heading', { level: 1, name: 'Sessions' })).toBeTruthy()
    const headings = screen.getAllByRole('heading').map((h) => h.textContent).filter((text) => text !== 'Sessions')
    expect(headings).toEqual(['Titles', 'Summaries', 'Goals', 'Questions', 'History'])
  })

  it('shows no save bar until something changes, then saves only the part that changed', async () => {
    renderPage()

    // Keep going is on by default; no save bar yet.
    const keepGoing = await screen.findByRole('switch', { name: 'Keep going after approval' })
    await waitFor(() => expect(keepGoing.getAttribute('aria-checked')).toBe('true'))
    expect(screen.queryByRole('button', { name: /^save$/i })).toBeNull()

    // Toggle it off to make a change.
    fireEvent.click(keepGoing)
    fireEvent.click(await screen.findByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(saved).toEqual(['goals']))
  })

  it('saves two edited parts with one Save', async () => {
    renderPage()

    // Keep going is on by default; toggle it off to make a change.
    const keepGoing = await screen.findByRole('switch', { name: 'Keep going after approval' })
    await waitFor(() => expect(keepGoing.getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(keepGoing)
    // Idle compaction is on by default; toggle it off to make a change.
    fireEvent.click(screen.getByRole('switch', { name: 'Summarize idle sessions' }))
    fireEvent.click(await screen.findByRole('button', { name: /^save$/i }))

    await waitFor(() => expect([...saved].sort()).toEqual(['goals', 'summarization']))
  })

  it('does not let a mistake under one heading block saving another', async () => {
    renderPage()

    // Keep going is on by default; toggle it off to make a change.
    const keepGoing = await screen.findByRole('switch', { name: 'Keep going after approval' })
    await waitFor(() => expect(keepGoing.getAttribute('aria-checked')).toBe('true'))
    fireEvent.change(screen.getByLabelText('Summarize when a session reaches'), { target: { value: '0' } })
    expect(await screen.findByText('A whole number of tokens, or empty for Auto.')).toBeTruthy()

    fireEvent.click(keepGoing)
    fireEvent.click(await screen.findByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(saved).toEqual(['goals']))
  })
})
