/**
 * What a tool row says about the call's approval: waiting for it, how the
 * user answered (live, ``useApprovalStore``), or why it did not run (read
 * from the result, so it survives a reload). The texts are the backend's
 * (``appv3/crates/agent/src/agent/gate.rs``).
 */
import { useApprovalStore, type ApprovalOutcome } from '@/stores/useApprovalStore'

export type ApprovalLabel = { text: string; tone: 'wait' | 'refused' | 'muted' }

const RESULT_LABELS: readonly [string, ApprovalLabel][] = [
  ["Error: Denied by the user's permission rule", { text: 'Denied by your rule', tone: 'refused' }],
  ['Error: The user denied this call.', { text: 'Denied by you', tone: 'refused' }],
  ["Error: Not run: the user's permission rules ask before", { text: 'Not run · nobody to approve', tone: 'muted' }],
  ['Not run: the user sent a new message instead of answering.', { text: 'Not run · you sent a message', tone: 'muted' }],
]

/** The label a finished call's result carries, if the permission gate stopped it. */
export function refusalLabel(result: string | undefined): ApprovalLabel | null {
  const text = result?.trimStart() ?? ''
  return RESULT_LABELS.find(([prefix]) => text.startsWith(prefix))?.[1] ?? null
}

function outcomeLabel(o: ApprovalOutcome): ApprovalLabel | null {
  switch (o.outcome) {
    case 'allowed':
      return { text: o.ruleError ? 'Allowed once · rule not saved' : 'Allowed once', tone: 'muted' }
    case 'always_allowed':
      return { text: o.rule ? `Allowed · rule added: ${o.rule}` : 'Allowed · rule added', tone: 'muted' }
    default:
      return null
  }
}

/** The row's approval label for call ``toolCallId``, whose result is ``result``. */
export function useApprovalLabel(toolCallId: string | undefined, result: string | undefined): ApprovalLabel | null {
  const waiting = useApprovalStore((s) => Boolean(toolCallId) && Object.values(s.open).some((c) => c.toolCallId === toolCallId))
  const outcome = useApprovalStore((s) => (toolCallId ? s.outcomes[toolCallId] ?? null : null))
  if (waiting) return { text: 'Waiting for approval', tone: 'wait' }
  return refusalLabel(result) ?? (outcome ? outcomeLabel(outcome) : null)
}
