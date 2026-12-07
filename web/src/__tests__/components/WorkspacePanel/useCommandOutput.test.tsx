/**
 * The command tab's reads, through the real hook: each read starts where the
 * last ended, a failure says why and the next answer clears it, and a
 * command the session no longer has says so.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import type { CommandOutputResponse } from '@/api/types'

const answers: Array<CommandOutputResponse | null | Error> = []
const froms: Array<number | undefined> = []
mock.module('@/api/client', () => ({
  getCommandOutput: async (_session: string, _number: number, from?: number) => {
    froms.push(from)
    const answer = answers.shift()
    if (answer instanceof Error) throw answer
    return answer ?? null
  },
}))

const { useCommandOutput } = await import('@/components/WorkspacePanel/useCommandOutput')

function ended(text: string, from: number, next: number): CommandOutputResponse {
  return {
    number: 2, command: 'make dev', description: 'Dev server', started_at: 100, waited: false, running: false,
    outcome: { end: 'exited', exit_code: 0, signal: null, ran_seconds: 3 },
    output: { text, from, next, size: next, earlier_hidden: false, reset: false },
  }
}

afterEach(() => {
  cleanup()
  answers.length = 0
  froms.length = 0
})

describe('useCommandOutput', () => {
  it('reads from the end of the log, then from where the last read ended', async () => {
    answers.push(ended('one\n', 0, 4), ended('two\n', 4, 8))
    const { result } = renderHook(() => useCommandOutput('s1', 2, true))
    await waitFor(() => expect(result.current.text).toBe('one\n'))
    act(() => result.current.refresh())
    await waitFor(() => expect(result.current.text).toBe('one\ntwo\n'))
    expect(froms).toEqual([undefined, 4])
    expect(result.current.info?.description).toBe('Dev server')
  })

  it('says why a read failed, and clears it on the next answer', async () => {
    answers.push(new Error('offline'), ended('one\n', 0, 4))
    const { result } = renderHook(() => useCommandOutput('s1', 2, true))
    await waitFor(() => expect(result.current.error).toBe('offline'))
    expect(result.current.info).toBeNull()
    act(() => result.current.refresh())
    await waitFor(() => expect(result.current.text).toBe('one\n'))
    expect(result.current.error).toBeNull()
  })

  it('says when the session has no such command', async () => {
    answers.push(null)
    const { result } = renderHook(() => useCommandOutput('s1', 9, true))
    await waitFor(() => expect(result.current.missing).toBe(true))
  })
})
