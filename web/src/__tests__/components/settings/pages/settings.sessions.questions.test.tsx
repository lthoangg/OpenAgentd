/** Settings → Sessions → Questions: what an unanswered question does when it expires. */
import { describe, expect, it, mock } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'

mock.module('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
}))

mock.module('@/hooks/use-mobile', () => ({
  useIsMobile: () => false,
}))

import { SettingsPartsPage } from '@/components/settings/SettingsPartsPage'
import { useQuestionsPart } from '@/components/settings/pages/sessions/questions'
import { useSettingsServer } from '@/__tests__/helpers/settings/server'

function QuestionsSettingsPage() {
  return <SettingsPartsPage title="Chats" description="Names, summaries, goals, questions and history." parts={[useQuestionsPart()]} />
}

const server = useSettingsServer()

const QUESTIONS = { on_no_reply: 'stop', reply_window_seconds: 240 }

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}><QuestionsSettingsPage /></QueryClientProvider>)
}

describe('Sessions settings: Questions', () => {
  it('stops where it blocks by default and saves the recommendation choice', async () => {
    const bodies: unknown[] = []
    server.use(
      http.get('http://localhost/api/settings/questions', () => HttpResponse.json(QUESTIONS)),
      http.put('http://localhost/api/settings/questions', async ({ request }) => {
        const body = await request.json()
        bodies.push(body)
        return HttpResponse.json({ ...QUESTIONS, ...(body as object) })
      }),
    )
    renderPage()

    const stop = await screen.findByRole('radio', { name: 'Stop where it blocks' })
    await waitFor(() => expect(stop.getAttribute('aria-checked')).toBe('true'))
    expect(screen.getByText(/After 4 minutes\. The agent finishes what does not need your answer/)).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: 'Use its recommendation' }))
    expect(screen.getByText(/goes on with the option it recommended.*still waits for your yes before anything destructive or public\./)).toBeTruthy()
    fireEvent.click(await screen.findByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(bodies).toEqual([{ on_no_reply: 'recommend' }]))
  })
})
