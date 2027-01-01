import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { useToastStore } from '@/stores/useToastStore'
import { createHistorySlice } from './history-slice'
import { createSessionSlice } from './session-slice'
import { createStreamSlice, clearReconnectTimer } from './stream-slice'
import { createRevertSlice } from './revert-slice'
import { createPendingSlice } from './pending-slice'
import { createUISlice } from './ui-slice'
import { FAILURE_SOURCES, isProviderFailure } from './failure-state'
import { markPageUnloading, pageUnloading } from '@/stores/page-life'
import { AGENT_WORKING, type AgentStore } from './types'

export { isAwaitingRestartOutput } from './run-state'

export type {
  AgentStream,
  CacheInvalidation,
  PendingMessage,
  ResolvedQuestion,
  AgentStoreState,
  AgentStore,
} from './types'

/** A title for an error that came without one. An action the user took names its own (`actionError`). */
export function inferErrorTitle(message: string, category?: string): string {
  if (category === 'provider') return 'Provider error'
  if (category === 'network') return 'Network error'

  const lower = message.toLowerCase()
  if (lower.includes('rate limit') || lower.includes('429')) return 'Rate limit exceeded'
  if (
    lower.includes('authentication') ||
    lower.includes('invalid api key') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return 'Provider authentication failed'
  }
  if (
    lower.includes('connection') ||
    lower.includes('timeout') ||
    lower.includes('failed to fetch') ||
    lower.includes('load failed') ||
    lower.includes('network error')
  ) {
    // The link between this app and its server; a provider's failure
    // arrives from the server with its own title.
    return "Can't reach the server"
  }
  if (lower.includes('compact') || lower.includes('compaction')) return "Couldn't summarize earlier messages"
  return 'The agent stopped'
}

export const useAgentStore = create<AgentStore>()(
  immer((...a) => ({
    ...createSessionSlice(...a),
    ...createHistorySlice(...a),
    ...createStreamSlice(...a),
    ...createRevertSlice(...a),
    ...createPendingSlice(...a),
    ...createUISlice(...a),
  }))
)

useAgentStore.subscribe((state, prev) => {
  if (pageUnloading()) return
  for (const source of FAILURE_SOURCES) {
    // A message that did not go out is said under the message box (``SendFailure``).
    if (source === 'send') continue
    const slot = state.failureSlots[source]
    const before = prev.failureSlots[source]
    // A failure already shown (the same object, or the same text) is not raised again.
    if (slot.kind !== 'failed' || (before.kind === 'failed' && before.error === slot.error)) continue
    const err = slot.error
    const isObj = typeof err === 'object' && err !== null
    const message = isObj ? err.message : err
    const customTitle = isObj ? err.title : undefined
    const category = isObj ? err.category : undefined
    const code = isObj ? err.code : undefined

    // Provider errors are displayed in-transcript in the chat area and kept there — skip floating toasts for them.
    if (isProviderFailure(customTitle, message, code, category)) {
      continue
    }

    const title = customTitle || inferErrorTitle(message, category)
    useToastStore.getState().push({
      tone: 'error',
      title,
      ...(message !== title && { description: message }),
      ...(code === AGENT_WORKING && { action: { label: 'Stop', onAction: () => { void useAgentStore.getState().stopAgent() } } }),
    })
  }
})

if (typeof window !== 'undefined') {
  // On pagehide, not beforeunload: a page with unsaved settings cancels
  // beforeunload, and after Stay its feed must keep running.
  const stopFeed = () => {
    markPageUnloading()
    useAgentStore.setState((state) => {
      state._abortController?.abort()
      clearReconnectTimer(state)
    })
  }
  window.addEventListener('pagehide', stopFeed)
}
