/**
 * An automation's detail lists its runs, newest first, each opening its
 * session; a task that replies in one session of the user's offers it.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ScheduledTaskResponse, SessionResponse } from '@/api/types'
import { RecentRuns, RECENT_RUNS_SHOWN } from '@/components/SchedulerPanel/RecentRuns'
import { queryKeys } from '@/queries/keys'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

afterEach(cleanup)

const TASK = { id: 't', slug: 'nightly', name: 'Nightly', workspace: '/repo', session_id: null } as ScheduledTaskResponse
const run = (n: number, extra: Partial<SessionResponse> = {}): SessionResponse => ({
  id: `r${n}`, title: `Run ${n}`, workspace: '/repo', scheduled_task_name: 'Nightly',
  created_at: new Date().toISOString(), updated_at: null, agent_name: 'code', ...extra,
})

function renderRuns(task: ScheduledTaskResponse, runs: SessionResponse[] | null, onOpen = mock(() => {})) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  if (runs) client.setQueryData(queryKeys.session.sessions.runs('/repo', 'Nightly'), { pages: [{ data: runs, has_more: false, next_cursor: null }], pageParams: [null] })
  render(<QueryClientProvider client={client}><RecentRuns task={task} onOpenSession={onOpen} /></QueryClientProvider>)
  return onOpen
}

describe('RecentRuns', () => {
  it('lists the newest runs with their state, each opening its session, then Show all', () => {
    const runs = Array.from({ length: 7 }, (_, i) => run(7 - i, i === 0 ? { activity: 'working' } : i === 1 ? { activity: 'needs_input' } : {}))
    const onOpen = renderRuns(TASK, runs)
    const list = screen.getByRole('list', { name: 'Runs of Nightly' })
    expect(list.querySelectorAll('li button[aria-label^="Run "]')).toHaveLength(RECENT_RUNS_SHOWN)
    expect(screen.getByRole('button', { name: /^Run 7, Running/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Run 6, Needs you/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /^Run 6/ }))
    expect(onOpen).toHaveBeenCalledWith('r6')

    fireEvent.click(screen.getByRole('button', { name: 'Show all 7' }))
    expect(screen.getByRole('button', { name: /^Run 1/ })).toBeTruthy()
  })

  it('says a run failed when its last turn stopped on an error', () => {
    renderRuns(TASK, [run(2, { last_error: 'exit 1' })])
    expect(screen.getByRole('button', { name: /^Run 2, Failed/ })).toBeTruthy()
  })

  it('takes no room before the first run', () => {
    renderRuns(TASK, [])
    expect(screen.queryByText('Recent runs')).toBeNull()
  })

  it("offers the user's own session for a task that replies there", () => {
    const onOpen = renderRuns({ ...TASK, session_id: 'mine' }, null)
    fireEvent.click(screen.getByRole('button', { name: /Its session/ }))
    expect(onOpen).toHaveBeenCalledWith('mine')
  })
})
