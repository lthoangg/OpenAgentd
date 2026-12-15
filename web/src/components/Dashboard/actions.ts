/**
 * What the Dashboard's controls do. Opening a session leaves the Dashboard
 * for its chat (Back returns). Review plan and Changes keep the Dashboard
 * and open that session's canvas beside it (stores/useDashboardCanvasStore).
 * A phone has no room beside it (`phone`): they open the chat, then its
 * canvas over it once the chat holds that session.
 * Open a terminal here opens the chat, then its terminal.
 * New session (the empty state) opens a draft itself, in the last workspace
 * or Chat: the chat's own New session keeps a draft hidden behind the
 * Dashboard, or does nothing without a workspace.
 */
import { useCallback } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { postAgentChat } from '@/api/client'
import { failureToast } from '@/lib/failure-toast'
import { APP_EVENTS, dispatchAppEvent, type AppEvent } from '@/lib/app-events'
import { startNewSession } from '@/lib/new-session'
import { queryKeys } from '@/queries'
import { useChatWorkspace } from '@/queries/useChatWorkspace'
import { useAgentStore } from '@/stores/useAgentStore'
import { useDashboardCanvasStore, type DashboardCanvasView } from '@/stores/useDashboardCanvasStore'
import { useToastStore } from '@/stores/useToastStore'
import { loadLastWorkspace } from '@/utils/workspace'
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

/** How long a phone waits for the chat it opened to load before giving up on its canvas. */
const OPEN_WAIT_MS = 10_000

/** Once the chat holds `sessionId` and knows its workspace (the canvas needs it), ask it for `event`. */
function whenChatHolds(sessionId: string, event: AppEvent): void {
  const holds = (state: { sessionId: string | null; _workspace: string | null }) => state.sessionId === sessionId && Boolean(state._workspace)
  if (holds(useAgentStore.getState())) return afterMount(() => dispatchAppEvent(event))
  const stop = useAgentStore.subscribe((state) => {
    if (!holds(state)) return
    done()
    afterMount(() => dispatchAppEvent(event))
  })
  const timer = window.setTimeout(() => done(), OPEN_WAIT_MS)
  function done() {
    stop()
    window.clearTimeout(timer)
  }
}

/** Show `sessionId`'s canvas beside the Dashboard (DashboardView serves it). */
function showSessionCanvas(sessionId: string, view: DashboardCanvasView): void {
  useDashboardCanvasStore.setState({ request: { sessionId, view } })
}

/** New session from the empty state, or `null` (no button) before any workspace is known. */
export function useDashboardNewSession(): (() => void) | null {
  const router = useRouter()
  const chat = useChatWorkspace()
  const workspace = loadLastWorkspace()?.path ?? chat?.path
  if (!workspace) return null
  return () => { startNewSession({ navigate: (args) => router.navigate(args), workspace }) }
}

export function useDashboardActions({ phone = false }: { phone?: boolean } = {}): DashboardActions {
  const router = useRouter()
  const queryClient = useQueryClient()
  const open = useCallback((sessionId: string) => {
    void router.navigate({ to: '/$sessionId', params: { sessionId } })
  }, [router])
  const showCanvas = useCallback((sessionId: string, view: DashboardCanvasView) => {
    if (!phone) return showSessionCanvas(sessionId, view)
    open(sessionId)
    whenChatHolds(sessionId, view === 'plan' ? APP_EVENTS.openPlan : APP_EVENTS.openChanges)
  }, [open, phone])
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
    showPlan: useCallback((id: string) => showCanvas(id, 'plan'), [showCanvas]),
    showChanges: useCallback((id: string) => showCanvas(id, 'review'), [showCanvas]),
    openTerminal: useCallback((id: string) => openThen(id, APP_EVENTS.openTerminal), [openThen]),
  }
}
