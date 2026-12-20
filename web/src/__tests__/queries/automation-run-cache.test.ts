import { describe, expect, it } from 'bun:test'
import { QueryClient } from '@tanstack/react-query'
import { cachedRunOf, holdsRunOf } from '@/queries/automation-run-cache'
import { queryKeys } from '@/queries/keys'

type Row = { id: string; workspace?: string; scheduled_task_name?: string }
const page = (data: Row[]) => ({ pages: [{ data, has_more: false, next_cursor: null }], pageParams: [null] })

describe('automation run cache', () => {
  it('finds the automation of a run from any cached list, and the lists holding a run of it', () => {
    const client = new QueryClient()
    client.setQueryData(queryKeys.session.sessions.runs('/repo', 'Nightly'), page([{ id: 'r2', workspace: '/repo', scheduled_task_name: 'Nightly' }]))
    client.setQueryData(queryKeys.session.sessions.workspace('/repo', 'activity'), page([{ id: 'mine', workspace: '/repo' }]))

    expect(cachedRunOf(client, 'r2')).toEqual({ workspace: '/repo', name: 'Nightly' })
    expect(cachedRunOf(client, 'mine')).toBeNull()
    expect(cachedRunOf(client, 'gone')).toBeNull()

    const head = page([{ id: 'r5', workspace: '/repo', scheduled_task_name: 'Nightly' }])
    expect(holdsRunOf(head, '/repo', 'Nightly')).toBe(true)
    expect(holdsRunOf(head, '/other', 'Nightly')).toBe(false)
    expect(holdsRunOf(head, '/repo', 'Triage')).toBe(false)
    expect(holdsRunOf(undefined, '/repo', 'Nightly')).toBe(false)
  })
})
