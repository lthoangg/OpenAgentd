/**
 * What, if anything, the agent needs: a tool call waiting for approval,
 * the open question, or the error a finished run stopped on. One at a time,
 * in that order; each takes the composer's place (``NeedFrame``). A plan to
 * approve is not among them: it is answered in the Plan tab, and
 * ``PlanWaitingStrip`` above the composer opens it. ``id`` changes with each
 * new need, so a "Reply in chat" for one does not hide the next.
 */
import type { ContentBlock } from '@/api/types'
import { endingProviderError, isAuthFailureMessage, messageProviderId, providerErrorDetails } from '@/components/AgentView/provider-status'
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
  /** Retrying now cannot help (the hosted model refused): another model leads. */
  switchFirst: boolean
  /** When the refusal lifts (unix seconds), for a live countdown; null when not said. */
  resetsAt: number | null
  /** What Copy details copies; only a hosted refusal, whose card shows no raw detail. */
  copyText: string | null
  /** The error's code (`provider_auth_failed`…), when the block carries one. */
  code: string | null
  /** The provider an authentication failure went to (its registry id),
   * parsed from the message the server writes; null when not named. */
  provider: string | null
}

export type ComposerNeed =
  | { kind: 'approval'; id: string }
  | { kind: 'question'; id: string }
  | ({ kind: 'error' } & RunStoppedError)

/**
 * The hosted model's refusals (`AgentError::Hosted`): its own plain sentence,
 * so no raw code under it, and a retry before the reset meets the same answer.
 */
const HOSTED_REFUSALS = new Set(['usage_limit_reached', 'hosted_model_unavailable', 'model_access_required', 'hosted_model_off', 'allowance_ended'])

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
    const extra = ending.extra ?? {}
    const custom = typeof extra.message === 'string' ? extra.message : ''
    const message = custom || ending.content || 'The model provider returned an error.'
    const hosted = typeof extra.code === 'string' && HOSTED_REFUSALS.has(extra.code)
    const code = typeof extra.code === 'string' && extra.code !== '' ? extra.code : null
    return {
      id: ending.id,
      message,
      detail: hosted ? null : detailOf(ending),
      switchFirst: hosted,
      resetsAt: hosted && typeof extra.resets_at === 'number' ? extra.resets_at : null,
      copyText: hosted ? providerErrorDetails({ title: typeof extra.title === 'string' ? extra.title : undefined, message, extra }) : null,
      code,
      provider: code === 'provider_auth_failed' ? messageProviderId(message) : null,
    }
  }
  if (stream.status === 'error' && stream.lastError) {
    // The session in the id: a reply to one session's failure does not set aside another's with the same text.
    // After a reload the stored error is its text alone: the auth failure's
    // own sentence still says what it was, so Fix key leads there too.
    const auth = isAuthFailureMessage(stream.lastError)
    return {
      id: `last:${state.sessionId}:${stream.lastError}`,
      message: stream.lastError,
      detail: null,
      switchFirst: false,
      resetsAt: null,
      copyText: null,
      code: auth ? 'provider_auth_failed' : null,
      provider: auth ? messageProviderId(stream.lastError) : null,
    }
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
