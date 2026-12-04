import { useContext, useMemo } from 'react'
import { QueryClient, QueryClientContext, useQuery } from '@tanstack/react-query'

import { listTeam } from '@/api/client'
import type { TeamMember } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { useAgentStore } from '@/stores/useAgentStore'

/**
 * Stands in for the app's client where there is none (a transcript rendered
 * on its own), so the query below can be called unconditionally and stay off.
 */
const NO_CLIENT = new QueryClient()

/** The open session's team: who it handed work to, found by handle or by session. */
export interface TeamRoster {
  members: readonly TeamMember[]
  byHandle: ReadonlyMap<string, TeamMember>
  bySession: ReadonlyMap<string, TeamMember>
  /** The session id wins (a handle is only unique per sender); the handle is the fallback. */
  find(handle?: string | null, sessionId?: string | null): TeamMember | undefined
}

/**
 * The open session's team: the roster the sidebar shares (same key, so one
 * request), which holds each member's session, workspace, state and start. A
 * ``team`` tool result is a snapshot from when the call ran; the roster is how
 * a row learns where its agent is now. ``null`` until it loads, and always
 * without a query client or session.
 */
export function useTeamRoster(enabled = true): TeamRoster | null {
  const client = useContext(QueryClientContext)
  const sessionId = useAgentStore((state) => state.sessionId)
  const { data } = useQuery(
    {
      queryKey: queryKeys.session.team(sessionId ?? ''),
      queryFn: () => listTeam(sessionId!),
      enabled: enabled && Boolean(client && sessionId),
      staleTime: 5000,
    },
    client ?? NO_CLIENT,
  )
  return useMemo(() => {
    const members = data?.team
    if (!members) return null
    const byHandle = new Map(members.map((member) => [member.handle, member]))
    const bySession = new Map(members.map((member) => [member.session_id, member]))
    return {
      members,
      byHandle,
      bySession,
      find: (handle, id) => (id ? bySession.get(id) : undefined) ?? (handle ? byHandle.get(handle) : undefined),
    }
  }, [data])
}
