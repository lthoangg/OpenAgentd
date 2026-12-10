/**
 * The palette's Pin session / Unpin session (``buildPinCommand``) for the
 * session on show. Its row comes from the query cache (the sidebar's lists,
 * else the session's own detail), read only while the palette is open.
 */
import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import type { SessionResponse } from '@/api/types'
import { queryKeys } from '@/queries/keys'
import { findCachedSession, useSetSessionPinnedMutation } from '@/queries/useSessionsQuery'
import { useToastStore } from '@/stores/useToastStore'
import type { Command } from '../CommandPalette'
import { buildPinCommand } from './paletteSessionCommands'

export function usePalettePinCommand({ sessionId, paletteOpen }: { sessionId: string | null; paletteOpen: boolean }): Command[] {
  const queryClient = useQueryClient()
  const { mutate } = useSetSessionPinnedMutation()
  const pushToast = useToastStore((s) => s.push)
  // Read when the palette opens: a pick closes it, so the label is never stale on screen.
  const session = paletteOpen && sessionId
    ? findCachedSession(queryClient, sessionId) ?? queryClient.getQueryData<SessionResponse>(queryKeys.session.sessions.detail(sessionId)) ?? null
    : null
  const pinnedAt = session?.pinned_at ?? null
  const parent = session?.parent_session_id ?? null
  const id = session?.id ?? null
  return useMemo(() => buildPinCommand(id ? { id, pinned_at: pinnedAt, parent_session_id: parent } : null, (target, pinned) => {
    mutate(
      { id: target, pinned },
      { onError: () => pushToast({ tone: 'error', title: pinned ? "Couldn't pin session" : "Couldn't unpin session" }) },
    )
  }), [id, pinnedAt, parent, mutate, pushToast])
}
