/**
 * What, if anything, the agent needs: a tool call waiting for approval,
 * the open question, or the error a finished run stopped on. One at a time,
 * in that order; each takes the composer's place (``NeedFrame``). A plan to
 * approve is not among them: it is answered in the Plan tab, and
 * ``PlanWaitingStrip`` above the composer opens it. ``id`` changes with each
 * new need, so a "Reply in chat" for one does not hide the next.
 */
import { plainError, type PlainError } from '@/components/AgentView/plain-error'
import { endingProviderError } from '@/components/AgentView/provider-status'
import { useAgentStore, type AgentStoreState } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useShallow } from 'zustand/react/shallow'
import { useApprovalStore } from '@/stores/useApprovalStore'

export interface RunStoppedError extends PlainError {
  id: string
  /** Retrying now cannot help (the hosted model refused): another model leads. */
  switchFirst: boolean
  /** When the refusal lifts (unix seconds), for a live countdown; null when not said. */
  resetsAt: number | null
}

export type ComposerNeed =
  | { kind: 'approval'; id: string }
  | { kind: 'question'; id: string }
  | ({ kind: 'error' } & RunStoppedError)

/**
 * The hosted model's refusals (`AgentError::Hosted`): a retry before the
 * reset meets the same answer.
 */
const HOSTED_REFUSALS = new Set(['usage_limit_reached', 'hosted_model_unavailable', 'model_access_required', 'hosted_model_off', 'allowance_ended'])

/** The error the lead's last turn stopped on, or ``null`` (still running, or it ended well). */
export function runStoppedError(state: AgentStoreState): RunStoppedError | null {
  const stream = state.leadName ? state.agentStreams[state.leadName] : undefined
  if (!stream || stream.status === 'working' || stream.status === 'waiting_input') return null
  const ending = endingProviderError([...stream.blocks, ...stream.currentBlocks])
  if (ending) {
    const extra = ending.extra ?? {}
    const custom = typeof extra.message === 'string' ? extra.message : ''
    const message = custom || ending.content || 'The model provider returned an error.'
    const hosted = typeof extra.code === 'string' && HOSTED_REFUSALS.has(extra.code)
    return {
      ...plainError(message, extra),
      id: ending.id,
      switchFirst: hosted,
      resetsAt: hosted && typeof extra.resets_at === 'number' ? extra.resets_at : null,
    }
  }
  if (stream.status === 'error' && stream.lastError) {
    // The session in the id: a reply to one session's failure does not set aside another's with the same text.
    return { ...plainError(stream.lastError), id: `last:${state.sessionId}:${stream.lastError}`, switchFirst: false, resetsAt: null }
  }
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
