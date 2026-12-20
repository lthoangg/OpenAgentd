import { useInfiniteQuery } from '@tanstack/react-query'
import { listSessions } from '@/api/client'
import type { SessionPageResponse } from '@/api/types'
import { queryKeys } from './keys'

/** Runs read per page of an automation's fold. */
export const AUTOMATION_RUNS_PAGE_SIZE = 20

/**
 * An automation's runs fold under one row in the sidebar's lists
 * (``fold_runs``): that row is the newest run and carries an ``automation``
 * summary. Its fold, and the Automations detail, read the runs from here:
 * the runs of automation ``name`` in ``workspace``, newest first, paged.
 * Infinite-list shaped and under ``sessions.all()``, so the in-place row
 * patches (turn state, titles) reach it.
 */
export function useAutomationRunsQuery(workspace: string, name: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.runs(workspace, name),
    queryFn: ({ pageParam, signal }) =>
      listSessions(pageParam, AUTOMATION_RUNS_PAGE_SIZE, { workspace, scheduledTask: name, sort: 'activity' }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: SessionPageResponse) => (lastPage.has_more ? lastPage.next_cursor : undefined),
    enabled: enabled && Boolean(workspace) && Boolean(name),
    staleTime: 5000,
  })
}
