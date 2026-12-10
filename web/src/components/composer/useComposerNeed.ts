/**
 * What, if anything, the agent needs: a tool call waiting for approval,
 * the open question, the plan waiting for approval, or the error a finished
 * run stopped on. One at a time, in that order. A question or an error takes the composer's place
 * (``NeedFrame``); a plan is answered in the Plan tab, so the slot draws
 * nothing for it (``ComposerNeedSlot``). ``id`` changes with each new need,
 * so a "Reply in chat" for one does not hide the next.
 */
import { useEffect, useState } from 'react'
import type { ContentBlock } from '@/api/types'
import { endingProviderError } from '@/components/AgentView/provider-status'
import { useAgentStore, type AgentStoreState } from '@/stores/useAgentStore'
import { openQuestion } from '@/stores/useAgentStore/question-state'
import { useSessionPlanQuery } from '@/queries/useSessionPlanQuery'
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
  | { kind: 'plan'; id: string }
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
    return question.kind === 'plan_review' ? { kind: 'plan', id: question.id } : { kind: 'question', id: question.id }
  }
  const error = runStoppedError(state)
  return error ? { kind: 'error', ...error } : null
}

/**
 * Whether the plan for the plan review ``reviewId`` has loaded, so what shows
 * it (the composer's strip, the canvas's Plan tab) arrives whole instead of
 * swapping its words and growing a frame later. The review can come before
 * the cache knows of the plan (it held "no plan" from when the chat opened):
 * then it fetches the plan once and waits, and shows anyway if there is still
 * none. ``null`` (no review) is ready.
 */
export function usePlanLoadedFor(reviewId: string | null): boolean {
  const sessionId = useAgentStore((s) => s.sessionId)
  const query = useSessionPlanQuery(reviewId ? sessionId : null)
  const hasPlan = Boolean(query.data?.plan)
  const settled = !query.isPending
  const [checked, setChecked] = useState<string | null>(null)
  const { refetch } = query
  useEffect(() => {
    if (!reviewId || !settled || hasPlan || checked === reviewId) return
    let live = true
    void refetch().finally(() => { if (live) setChecked(reviewId) })
    return () => { live = false }
  }, [reviewId, settled, hasPlan, checked, refetch])
  return reviewId === null || hasPlan || checked === reviewId
}

export function useComposerNeed(): ComposerNeed | null {
  const need = useAgentStore(useShallow(needOf))
  const sessionId = useAgentStore((s) => s.sessionId)
  // A tool call waiting for approval comes first: the turn is held on it.
  const approvalId = useApprovalStore((s) => (sessionId ? s.open[sessionId]?.approvalId ?? null : null))
  const planLoaded = usePlanLoadedFor(need?.kind === 'plan' ? need.id : null)
  if (approvalId) return { kind: 'approval', id: approvalId }
  return need?.kind === 'plan' && !planLoaded ? null : need
}
