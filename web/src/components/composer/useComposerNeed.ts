/**
 * What, if anything, the agent needs: a tool call waiting for approval,
 * the open question, or the error a finished run stopped on. One at a time,
 * in that order; each takes the composer's place (``NeedFrame``). A plan to
 * approve is not among them: it is answered in the Plan tab, and
 * ``PlanWaitingStrip`` above the composer opens it. ``id`` changes with each
 * new need, so a "Reply in chat" for one does not hide the next.
 */
import type { ContentBlock } from '@/api/types'
import { endingProviderError } from '@/components/AgentView/provider-status'
import { useAgentStore, type AgentStoreState } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useShallow } from 'zustand/react/shallow'
import { useApprovalStore } from '@/stores/useApprovalStore'

export interface RunStoppedError {
  id: string
  /** The plain sentence. */
  message: string
  /** The raw detail on its own line (status, provider), when known. */
  detail: string | null
}

export type ComposerNeed =
  | { kind: 'approval'; id: string }
  | { kind: 'question'; id: string }
  | ({ kind: 'error' } & RunStoppedError)

function detailOf(block: ContentBlock): string | null {
  const extra = block.extra ?? {}
  const parts = [extra.status_code, extra.provider, extra.error_type ?? extra.code]
    .filter((part): part is string | number => (typeof part === 'string' && part.trim() !== '') || typeof part === 'number')
    .map(String)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** The error the lead's last turn stopped on, or ``null`` (still running, or it ended well). */
export function runStoppedError(state: AgentStoreState): RunStoppedError | null {
  const stream = state.leadName ? state.agentStreams[state.leadName] : undefined
  if (!stream || stream.status === 'working' || stream.status === 'waiting_input') return null
  const ending = endingProviderError([...stream.blocks, ...stream.currentBlocks])
  if (ending) {
    const custom = typeof ending.extra?.message === 'string' ? ending.extra.message : ''
    const message = custom || ending.content || 'The model provider returned an error.'
    return { id: ending.id, message, detail: detailOf(ending) }
  }
  if (stream.status === 'error' && stream.lastError) return { id: `last:${stream.lastError}`, message: stream.lastError, detail: null }
  return null
}

function needOf(state: AgentStoreState): ComposerNeed | null {
  const question = openQuestion(state)
  if (question && state.sessionId !== null && question.sessionId === state.sessionId) {
    return { kind: 'question', id: question.id }
  }
  const error = runStoppedError(state)
  return error ? { kind: 'error', ...error } : null
}

export function useComposerNeed(): ComposerNeed | null {
  const need = useAgentStore(useShallow(needOf))
  const sessionId = useAgentStore((s) => s.sessionId)
  // A tool call waiting for approval comes first: the turn is held on it.
  const approvalId = useApprovalStore((s) => (sessionId ? s.open[sessionId]?.approvalId ?? null : null))
  if (approvalId) return { kind: 'approval', id: approvalId }
  return need
}
