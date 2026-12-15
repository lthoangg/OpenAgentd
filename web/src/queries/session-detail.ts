/**
 * `GET /agent/sessions/:id` as the app layout reads it: which folder a
 * session belongs to, when the loaded session list does not say.
 */
import type { QueryClient } from '@tanstack/react-query'
import { getSession } from '@/api/client'
import { isMissingSessionError } from '@/lib/session-errors'
import { queryKeys } from './keys'

export function sessionDetailQueryOptions(sessionId: string) {
  return {
    queryKey: queryKeys.session.sessions.detail(sessionId),
    queryFn: () => getSession(sessionId),
    staleTime: 30_000,
    // A session the server does not have will not appear on a retry.
    retry: (failures: number, error: unknown) => !isMissingSessionError(error) && failures < 3,
  }
}

interface CachedSessionPages {
  pages: Array<{ data: Array<{ id: string; workspace?: string | null }> }>
}

/**
 * The folder of `sessionId` as the loaded session list knows it: its row's.
 */
export function cachedSessionWorkspace(queryClient: QueryClient, sessionId: string): string | null {
  const cached = queryClient.getQueryData<CachedSessionPages>(queryKeys.session.sessions.infinite())
  for (const page of cached?.pages ?? []) {
    const row = page.data.find((session) => session.id === sessionId)
    if (row) return row.workspace ?? null
  }
  return null
}
