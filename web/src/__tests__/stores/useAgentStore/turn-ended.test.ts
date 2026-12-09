/**
 * A turn that ends is an event of the run machine, not something each hook
 * notices by remembering the last run: ``applyRun`` queues ``turn_ended``
 * when the run leaves ``running`` for any reason but a switch away, and the
 * cache bridge reads again what a turn may change that no other event names
 * (the workspace's uncommitted files, the provider accounts).
 */
import { describe, expect, it, mock } from 'bun:test'
import type { CacheInvalidation } from '@/stores/useAgentStore'
import { applyCacheInvalidations } from '@/stores/cache-invalidation-bridge'
import { applyRun, runOf, type RunEvent } from '@/stores/useAgentStore/run-state'
import { queryKeys } from '@/queries/keys'

function draftOf(live: boolean, workspace: string | null = '/w') {
  return { sessionRun: runOf(live), cacheInvalidations: [] as CacheInvalidation[], _workspace: workspace }
}

const TURN_ENDED = (workspace: string | null) => ({ kind: 'turn_ended', workspace })

describe('turn_ended', () => {
  const endings: RunEvent[] = [{ type: 'end' }, { type: 'report', live: false }, { type: 'snapshot', live: false }]
  for (const event of endings) {
    it(`is queued once when a live run takes ${event.type}${'live' in event ? ' (not live)' : ''}`, () => {
      const draft = draftOf(true)
      applyRun(draft, event)
      expect(draft.cacheInvalidations).toEqual([TURN_ENDED('/w')])
    })
  }

  it('is not queued for a switch away from a live session', () => {
    const draft = draftOf(true)
    applyRun(draft, { type: 'reset' })
    expect(draft.cacheInvalidations).toEqual([])
  })

  it('is not queued by a run that stays live or was never live', () => {
    const live = draftOf(true)
    applyRun(live, { type: 'report', live: true })
    applyRun(live, { type: 'mark_turn', at: 5 })
    const idle = draftOf(false)
    applyRun(idle, { type: 'end' })
    applyRun(idle, { type: 'report', live: false })
    expect([...live.cacheInvalidations, ...idle.cacheInvalidations]).toEqual([])
  })

  it('names no workspace for a session without one', () => {
    const draft = draftOf(true, null)
    applyRun(draft, { type: 'end' })
    expect(draft.cacheInvalidations).toEqual([TURN_ENDED(null)])
  })

  it("reads again the workspace's changes and the accounts", () => {
    const invalidateQueries = mock(() => Promise.resolve())
    const client = { invalidateQueries, setQueryData: mock(), setQueriesData: mock() }
    applyCacheInvalidations(client as never, [{ kind: 'turn_ended', workspace: '/w' }])
    expect(invalidateQueries.mock.calls.map((call) => (call as unknown as [{ queryKey: unknown }])[0].queryKey)).toEqual([
      queryKeys.coding.changes('/w'),
      queryKeys.settings.providers(),
    ])
  })

  it('reads again only the accounts when the session has no workspace', () => {
    const invalidateQueries = mock(() => Promise.resolve())
    const client = { invalidateQueries, setQueryData: mock(), setQueriesData: mock() }
    applyCacheInvalidations(client as never, [{ kind: 'turn_ended', workspace: null }])
    expect(invalidateQueries.mock.calls.map((call) => (call as unknown as [{ queryKey: unknown }])[0].queryKey)).toEqual([
      queryKeys.settings.providers(),
    ])
  })
})
