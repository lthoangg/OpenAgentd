/**
 * Which cached session lists an automation run's change reaches. Runs fold
 * under one row per automation (``fold_runs``) whose summary the server
 * computes, so a run's turn state re-reads the lists holding a run of it
 * (``use-global-event-stream``).
 */
import type { QueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/queries/keys'

type RunRow = { id: string; workspace?: string | null; scheduled_task_name?: string | null }

/** A cached session list, as far as these helpers read it. */
export type CachedRunPages = { pages?: { data: RunRow[] }[] } | undefined

/** The automation run ``sessionId`` belongs to, from any cached row of it. */
export function cachedRunOf(queryClient: QueryClient, sessionId: string): { workspace: string; name: string } | null {
  for (const [, data] of queryClient.getQueriesData<NonNullable<CachedRunPages>>({ queryKey: queryKeys.session.sessions.all() })) {
    for (const page of data?.pages ?? []) {
      const row = page.data.find((r) => r.id === sessionId)
      if (row?.scheduled_task_name && row.workspace) return { workspace: row.workspace, name: row.scheduled_task_name }
    }
  }
  return null
}

/** Whether a cached list holds a row of automation ``name`` in ``workspace``. */
export function holdsRunOf(data: CachedRunPages, workspace: string, name: string): boolean {
  return data?.pages?.some((page) => page.data.some((row) => row.scheduled_task_name === name && row.workspace === workspace)) === true
}
