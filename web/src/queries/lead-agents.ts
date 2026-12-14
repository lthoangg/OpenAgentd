import { useInfiniteQuery } from '@tanstack/react-query'
import { listSessions } from '@/api/client'
import { queryKeys } from './keys'

/**
 * Agent sessions fold under the lead session that started them: top-level
 * lists leave them out (``top_level``), the lead's row carries an ``agents``
 * summary, and its fold reads the agents from here: the agents ``leadId``
 * started with `team`, oldest first (one page), once its row unfolds.
 * Infinite-list shaped and under ``sessions.all()``, so the in-place row
 * patches (turn state, titles) reach it.
 */
export function useLeadAgentsQuery(leadId: string, enabled = true) {
  return useInfiniteQuery({
    queryKey: queryKeys.session.sessions.agents(leadId),
    queryFn: ({ signal }) => listSessions(null, 100, { parent: leadId }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: () => undefined,
    enabled,
    staleTime: 5000,
  })
}
