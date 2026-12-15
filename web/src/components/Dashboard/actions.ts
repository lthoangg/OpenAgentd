/**
 * What the Dashboard's controls do. Opening a session leaves the Dashboard
 * for its chat (Back returns). Review plan and Changes keep the Dashboard
 * and open that session's canvas beside it (stores/useDashboardCanvasStore).
 * Open a terminal here opens the chat, then its terminal.
 */
import { useCallback } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { postAgentChat } from '@/api/client'
import { failureToast } from '@/lib/failure-toast'
import { APP_EVENTS, dispatchAppEvent, type AppEvent } from '@/lib/app-events'
import { queryKeys } from '@/queries'
import { useDashboardCanvasStore, type DashboardCanvasView } from '@/stores/useDashboardCanvasStore'
import { useToastStore } from '@/stores/useToastStore'
import type { DashboardAsk, DashboardSession } from './model'

export interface DashboardActions {
  open: (sessionId: string) => void
  stop: (session: DashboardSession) => void
  showPlan: (sessionId: string) => void
  showChanges: (sessionId: string) => void
  openTerminal: (sessionId: string) => void
}

export const ASK_LABEL: Record<DashboardAsk, string> = { review: 'Review plan', answer: 'Answer', approve: 'Approve' }

/**
 * A card's own action: what the session needs from you (a plan opens beside
 * the Dashboard; a question or an approval lives in the chat), else its
 * Changes in a Git checkout, else the session.
 */
export function cardAction(session: Pick<DashboardSession, 'id' | 'ask'>, git: boolean, actions: DashboardActions): () => void {
  if (session.ask === 'review') return () => actions.showPlan(session.id)
  if (session.ask) return () => actions.open(session.id)
  return git ? () => actions.showChanges(session.id) : () => actions.open(session.id)
}

/** Two frames: the chat the navigation opened has mounted its canvas by then. */
function afterMount(run: () => void) {
  requestAnimationFrame(() => requestAnimationFrame(run))
}

/** Show `sessionId`'s canvas beside the Dashboard (DashboardView serves it). */
function showSessionCanvas(sessionId: string, view: DashboardCanvasView): void {
  useDashboardCanvasStore.setState({ request: { sessionId, view } })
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
    showPlan: useCallback((id: string) => showSessionCanvas(id, 'plan'), []),
    showChanges: useCallback((id: string) => showSessionCanvas(id, 'review'), []),
    openTerminal: useCallback((id: string) => openThen(id, APP_EVENTS.openTerminal), [openThen]),
  }
}
