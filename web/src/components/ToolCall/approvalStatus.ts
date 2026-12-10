/**
 * What a tool row says about the call's approval: waiting for it (live,
 * ``useApprovalStore``), or what the permission gate did, from the mark the
 * server keeps on the call's row (``extra.permission``, written by
 * ``appv3/crates/agent/src/agent/gate.rs``), so it survives a reload.
 */
import { useApprovalStore } from '@/stores/useApprovalStore'

export type ApprovalLabel = { text: string; tone: 'wait' | 'refused' | 'muted' }

const MARK_LABELS: Record<string, ApprovalLabel> = {
  denied_rule: { text: 'Denied by your rule', tone: 'refused' },
  denied_user: { text: 'Denied by you', tone: 'refused' },
  refused_unattended: { text: 'Not run · nobody to approve', tone: 'muted' },
  superseded: { text: 'Not run · you sent a message', tone: 'muted' },
  allowed_once: { text: 'Allowed once', tone: 'muted' },
  always_allowed: { text: 'Allowed · rule added', tone: 'muted' },
}

/** The label for the gate's mark on a finished call, if it stepped in. */
export function permissionLabel(mark: string | undefined): ApprovalLabel | null {
  return (mark && MARK_LABELS[mark]) || null
}

/** The row's approval label for call ``toolCallId``, whose gate mark is ``mark``. */
export function useApprovalLabel(toolCallId: string | undefined, mark: string | undefined): ApprovalLabel | null {
  const waiting = useApprovalStore((s) => Boolean(toolCallId) && Object.values(s.open).some((c) => c.toolCallId === toolCallId))
  if (waiting) return { text: 'Waiting for approval', tone: 'wait' }
  return permissionLabel(mark)
}
