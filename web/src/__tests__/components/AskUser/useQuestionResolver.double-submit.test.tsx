/**
 * Two fast taps on Send answer once. The guard reads the machine's own
 * value, not the last render's, so the second tap in the same tick is
 * refused instead of posting again and showing a false "resolved elsewhere".
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook } from '@testing-library/react'

const { useQuestionResolver } = await import('@/components/AskUser/useQuestionResolver')
const { useAgentStore } = await import('@/stores/useAgentStore')
const { clearQuestionDrafts, readQuestionDraft, writeQuestionDraft } = await import('@/components/AskUser/draft-cache')
const { queryClient } = await import('@/lib/query-client')
const { queryKeys } = await import('@/queries/keys')

const REAL_FETCH = globalThis.fetch
const question = { id: 'q1', kind: 'confirmation', questions: [] } as never

let posts = 0
let release: (response: Response) => void = () => {}

beforeEach(() => {
  posts = 0
  useAgentStore.setState({ sessionId: 's1' })
  globalThis.fetch = mock((input: unknown) => {
    // Only the answer's post counts; the resumed turn reads other routes.
    if (!String(input).endsWith('/answer')) return Promise.resolve(new Response('{}'))
    posts += 1
    // The first post stays open; a second one is the 409 of an answered question.
    if (posts > 1) return Promise.resolve(new Response(JSON.stringify({ detail: 'gone' }), { status: 409 }))
    return new Promise<Response>((resolve) => { release = resolve })
  }) as unknown as typeof fetch
})
afterEach(() => {
  cleanup()
  globalThis.fetch = REAL_FETCH
})

describe('useQuestionResolver — double tap', () => {
  it('posts once for two taps in the same tick, and is not submitting after', async () => {
    const { result } = renderHook(() => useQuestionResolver(question))
    await act(async () => {
      result.current.answer([['Approve']])
      result.current.answer([['Approve']])
    })
    expect(posts).toBe(1)
    expect(result.current.submitting).toBe(true)

    await act(async () => { release(new Response(JSON.stringify({ resumed: true }))) })
    expect(result.current.submitting).toBe(false)
    expect(result.current.error).toBeNull()
    expect(posts).toBe(1)
  })

  it('makes the sidebar read workspaces and sessions again once an answer lands', async () => {
    queryClient.setQueryData(queryKeys.coding.tree(), { repositories: [] })
    queryClient.setQueryData(queryKeys.session.sessions.all(), [])
    const { result } = renderHook(() => useQuestionResolver(question))
    await act(async () => { result.current.answer([['Apply']]) })
    expect(queryClient.getQueryState(queryKeys.coding.tree())?.isInvalidated).toBe(false)
    await act(async () => { release(new Response(JSON.stringify({ resumed: true }))) })
    expect(queryClient.getQueryState(queryKeys.coding.tree())?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(queryKeys.session.sessions.all())?.isInvalidated).toBe(true)
    queryClient.clear()
  })

  it('keeps what was typed when the question closed before the answer arrived', async () => {
    writeQuestionDraft('q1', { selected: {}, customText: { 0: 'SQLite' }, customActive: { 0: true }, step: 0 })
    const plain = { id: 'q1', questions: [], expiresAt: 1 } as never
    const { result } = renderHook(() => useQuestionResolver(plain))
    await act(async () => { result.current.answer([['SQLite']]) })
    await act(async () => { release(new Response(JSON.stringify({ detail: 'gone' }), { status: 409 })) })
    expect(readQuestionDraft('q1')).toMatchObject({ customText: { 0: 'SQLite' }, refused: true })
    clearQuestionDrafts()
  })

  it('takes a new answer once the first one failed, and clears the error', async () => {
    const { result } = renderHook(() => useQuestionResolver(question))
    await act(async () => { result.current.answer([['Approve']]) })
    await act(async () => { release(new Response(JSON.stringify({ detail: 'boom' }), { status: 500 })) })
    // What failed and what to do, in one line; the server's words are the detail.
    expect(result.current.error).toBe("Couldn't send the answer. Try again.")
    expect(result.current.errorDetail).toContain('boom')
    expect(result.current.submitting).toBe(false)

    await act(async () => { result.current.answer([['Approve']]) })
    expect(posts).toBe(2)
  })
})
