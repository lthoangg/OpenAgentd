/**
 * An answer chosen on a phone push's action waits for its session to open,
 * then goes over the app's own connection: only to the question the push
 * named, and only as one of its options.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { http, HttpResponse } from 'msw'
import { setupServer } from '@/__tests__/msw'

import {
  ANSWER_MAX_AGE_MS,
  holdNotificationAnswer,
  sendHeldNotificationAnswer,
  sendNotificationAnswer,
  takeNotificationAnswer,
} from '@/lib/notification-answer'

const server = setupServer()
let originalFetch: typeof fetch | undefined
let posted: { url: string; body: unknown }[] = []
let open: unknown = null

function question(id: string, labels: string[], extra: Record<string, unknown> = {}) {
  return {
    id,
    session_id: 's1',
    tool_call_id: 't1',
    created_at: '2026-12-15T00:00:00Z',
    questions: [{ question: 'Which dates?', header: 'Dates', options: labels.map((label) => ({ label, recommended: false })), multiple: false }],
    ...extra,
  }
}

beforeEach(() => {
  window.sessionStorage.clear()
  posted = []
  open = question('q1', ['20-23 Dec', '27-30 Dec'])
  server.listen({ onUnhandledFrame: 'error' })
  server.use(
    http.get('*/agent/:sid/question', () => HttpResponse.json({ question: open })),
    http.post('*/agent/:sid/question/:qid/answer', async ({ request }) => {
      posted.push({ url: new URL(request.url).pathname, body: await request.json() })
      return HttpResponse.json({ resumed: true })
    }),
  )
  originalFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    originalFetch!(typeof input === 'string' && input.startsWith('/') ? `http://localhost${input}` : input, init)) as typeof fetch
})

afterEach(() => {
  server.resetHandlers()
  server.close()
  if (originalFetch) globalThis.fetch = originalFetch
})

describe('an answer from a notification action', () => {
  it('is sent to the question the push named once its session opens', async () => {
    holdNotificationAnswer({ sessionId: 's1', questionId: 'q1', answer: '27-30 Dec' })
    expect(await sendNotificationAnswer('s1')).toBe('sent')
    expect(posted).toEqual([{ url: '/api/agent/s1/question/q1/answer', body: { answers: [['27-30 Dec']] } }])
    // Taken once.
    expect(await sendNotificationAnswer('s1')).toBe('none')
  })

  it('goes to its own session when the reloaded page finds it held', async () => {
    await sendHeldNotificationAnswer()
    expect(posted).toEqual([])
    holdNotificationAnswer({ sessionId: 's1', questionId: 'q1', answer: '20-23 Dec' })
    await sendHeldNotificationAnswer()
    expect(posted).toEqual([{ url: '/api/agent/s1/question/q1/answer', body: { answers: [['20-23 Dec']] } }])
  })

  it('sends nothing when the question was answered or replaced, or no longer offers the option', async () => {
    for (const [now, why] of [
      [null, 'answered elsewhere'],
      [question('q2', ['20-23 Dec', '27-30 Dec']), 'a newer question'],
      [question('q1', ['Something else']), 'the option is gone'],
      [question('q1', ['27-30 Dec'], { questions: [] }), 'not a single question'],
    ] as const) {
      open = now
      holdNotificationAnswer({ sessionId: 's1', questionId: 'q1', answer: '27-30 Dec' })
      expect([why, await sendNotificationAnswer('s1')]).toEqual([why, 'stale'])
    }
    expect(posted).toEqual([])
  })

  it('stays with its own session and expires', () => {
    holdNotificationAnswer({ sessionId: 's1', questionId: 'q1', answer: 'Yes' })
    expect(takeNotificationAnswer('s2')).toBeNull()
    expect(takeNotificationAnswer('s1', Date.now() + ANSWER_MAX_AGE_MS + 1)).toBeNull()
    holdNotificationAnswer({ sessionId: 's1', questionId: 'q1', answer: 'Yes' })
    expect(takeNotificationAnswer('s1')).toEqual({ sessionId: 's1', questionId: 'q1', answer: 'Yes' })
  })

  it('says it failed when the server is not reached', async () => {
    server.use(http.get('*/agent/:sid/question', () => HttpResponse.error()))
    holdNotificationAnswer({ sessionId: 's1', questionId: 'q1', answer: '27-30 Dec' })
    expect(await sendNotificationAnswer('s1')).toBe('failed')
  })
})
