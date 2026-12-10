import { useQuery } from '@tanstack/react-query'
import { getSessionPlan } from '@/api/client'
import { queryKeys } from './keys'

/** The session plan; refetched when the ``plan`` tool changes it and when a
 *  plan review closes. Edits made outside the app show on the next refetch. */
export function useSessionPlanQuery(sessionId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.plan(sessionId ?? ''),
    queryFn: () => getSessionPlan(sessionId as string),
    enabled: !!sessionId,
    staleTime: 5_000,
  })
}
