/**
 * OpenAgentd API client — tool approvals: the open approval card of a
 * session, and the user's answer to it (``/api/agent/{session}/approval``).
 */

import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

/** What the user chose on an approval card. */
export type ApprovalDecision = 'allow_once' | 'always_allow' | 'deny'

export type ApprovalAnswerResult = {
  outcome: 'allowed' | 'always_allowed' | 'denied'
  /** The rule Always allow added. */
  rule: string | null
  /** Why Always allow's rule could not be saved (the call ran once). */
  rule_error: string | null
}

/** The open approval card of a session (``approval_requested``'s payload), or ``null``. */
export async function getOpenApproval(sessionId: string): Promise<{ approval: Record<string, unknown> | null }> {
  const res = await fetch(`${apiBaseUrl()}/agent/${encodeURIComponent(sessionId)}/approval`)
  if (!res.ok) await parseDetailOrThrow(res, 'getOpenApproval')
  return res.json()
}

/** Answer the open approval card. A 409 means it closed already (another device, Stop, a new message). */
export async function answerApproval(sessionId: string, approvalId: string, decision: ApprovalDecision, reason?: string): Promise<ApprovalAnswerResult> {
  const res = await fetch(`${apiBaseUrl()}/agent/${encodeURIComponent(sessionId)}/approval/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(reason ? { decision, reason } : { decision }),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'answerApproval')
  return res.json()
}
