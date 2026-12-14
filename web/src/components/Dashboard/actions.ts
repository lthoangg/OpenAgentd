/**
 * What the Dashboard's controls do. Opening a session leaves the Dashboard
 * for its chat (Back returns); Changes and Open a terminal here open that
 * chat and then its canvas, which belongs to the open session's checkout.
 */
import { useCallback } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { postAgentChat } from '@/api/client'
import { failureToast } from '@/lib/failure-toast'
import { APP_EVENTS, dispatchAppEvent, type AppEvent } from '@/lib/app-events'
import { queryKeys } from '@/queries'
import { useToastStore } from '@/stores/useToastStore'
import type { DashboardSession } from './model'

export interface DashboardActions {
  open: (sessionId: string) => void
  stop: (session: DashboardSession) => void
  showChanges: (sessionId: string) => void
  openTerminal: (sessionId: string) => void
}

/** Two frames: the chat the navigation opened has mounted its canvas by then. */
function afterMount(run: () => void) {
  requestAnimationFrame(() => requestAnimationFrame(run))
}

export function useDashboardActions(): DashboardActions {
  const router = useRouter()
  const queryClient = useQueryClient()
  const open = useCallback((sessionId: string) => {
    void router.navigate({ to: '/$sessionId', params: { sessionId } })
  }, [router])
  const openThen = useCallback((sessionId: string, event: AppEvent) => {
    void router.navigate({ to: '/$sessionId', params: { sessionId } }).then(() => afterMount(() => dispatchAppEvent(event)))
  }, [router])
  const stop = useCallback((session: DashboardSession) => {
    postAgentChat(null, session.id, true, session.workspace).then(
      () => queryClient.invalidateQueries({ queryKey: queryKeys.session.sessions.active() }),
      (error: unknown) => useToastStore.getState().push(failureToast("Couldn't stop", error)),
    )
  }, [queryClient])
  return {
    open,
    stop,
    showChanges: useCallback((id: string) => openThen(id, APP_EVENTS.openChanges), [openThen]),
    openTerminal: useCallback((id: string) => openThen(id, APP_EVENTS.openTerminal), [openThen]),
  }
}
