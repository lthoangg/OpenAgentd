import { useQuery } from '@tanstack/react-query'
import { getPlanRevision, listPlanRevisions } from '@/api/client'
import { queryKeys } from './keys'

/** The kept revisions of the session plan while it is at `current`. */
export function usePlanRevisionsQuery(sessionId: string | null | undefined, current: number | undefined) {
  return useQuery({
    queryKey: queryKeys.planRevisions(sessionId ?? '', current ?? 0),
    queryFn: () => listPlanRevisions(sessionId as string),
    enabled: !!sessionId && current !== undefined,
    staleTime: Infinity,
  })
}

/** One revision's text (`null` when it was not kept). A revision never changes, so it is fetched once. */
export function usePlanRevisionTextQuery(sessionId: string | null | undefined, revision: number | null) {
  return useQuery({
    queryKey: queryKeys.planRevision(sessionId ?? '', revision ?? 0),
    queryFn: () => getPlanRevision(sessionId as string, revision as number),
    enabled: !!sessionId && revision !== null,
    staleTime: Infinity,
  })
}
