/**
 * Tool calls waiting for the user's approval, as the server announces them
 * (``approval_requested`` / ``approval_resolved`` on the session stream;
 * ``appv3/crates/agent/src/approvals.rs``).
 *
 * One card per session is open at a time; ``waiting`` says how many more
 * calls queue behind it. A reconnect replays the turn's events, so the card
 * comes back with them. ``outcomes`` keeps how each answered call ended for
 * its transcript row (a refusal also reads from the call's result after a
 * reload; an allow leaves no trace there).
 */
import { create } from 'zustand'

export type ApprovalReason =
  | { kind: 'rule'; rule: string }
  | { kind: 'plugin'; plugin: string; reason: string | null }

export type ApprovalCard = {
  approvalId: string
  sessionId: string
  /** The transcript row it belongs to: the call's, or the script's for a call inside one. */
  toolCallId: string
  inScript: boolean
  agent: string
  tool: string
  /** The command, ``server / tool``, the patch's file operations, a URL… */
  subject: string
  arguments: unknown
  reasons: ApprovalReason[]
  /** The rule **Always allow** adds, as text; ``null`` hides the button. */
  alwaysRule: string | null
  /** Calls queued behind this one. */
  waiting: number
}

export type ApprovalOutcome = {
  outcome: 'allowed' | 'always_allowed' | 'denied' | 'cancelled' | 'superseded'
  rule: string | null
  ruleError: string | null
}

type State = {
  /** The open card of each session, by session id. */
  open: Record<string, ApprovalCard>
  /** How each answered call ended, by its transcript row's id. */
  outcomes: Record<string, ApprovalOutcome>
  requested: (data: Record<string, unknown>) => void
  resolved: (data: Record<string, unknown>) => void
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

function reasonsOf(v: unknown): ApprovalReason[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((r): ApprovalReason[] => {
    if (!r || typeof r !== 'object') return []
    const o = r as Record<string, unknown>
    if (o.kind === 'rule' && typeof o.rule === 'string') return [{ kind: 'rule', rule: o.rule }]
    if (o.kind === 'plugin' && typeof o.plugin === 'string') return [{ kind: 'plugin', plugin: o.plugin, reason: strOrNull(o.reason) }]
    return []
  })
}

/** The card an ``approval_requested`` payload (or ``GET …/approval``) describes, or ``null``. */
export function cardOf(d: Record<string, unknown>): ApprovalCard | null {
  const approvalId = str(d.approval_id)
  const sessionId = str(d.session_id)
  if (!approvalId || !sessionId) return null
  return {
    approvalId,
    sessionId,
    toolCallId: str(d.tool_call_id),
    inScript: d.in_script === true,
    agent: str(d.agent),
    tool: str(d.tool),
    subject: str(d.subject),
    arguments: d.arguments ?? null,
    reasons: reasonsOf(d.reasons),
    alwaysRule: strOrNull(d.always_rule),
    waiting: typeof d.waiting === 'number' && d.waiting > 0 ? d.waiting : 0,
  }
}

const OUTCOMES = new Set<ApprovalOutcome['outcome']>(['allowed', 'always_allowed', 'denied', 'cancelled', 'superseded'])

export const useApprovalStore = create<State>()((set) => ({
  open: {},
  outcomes: {},
  requested: (data) => {
    const card = cardOf(data)
    if (!card) return
    set((s) => ({ open: { ...s.open, [card.sessionId]: card } }))
  },
  resolved: (data) => {
    const sessionId = str(data.session_id)
    const approvalId = str(data.approval_id)
    const toolCallId = str(data.tool_call_id)
    const outcome = str(data.outcome) as ApprovalOutcome['outcome']
    set((s) => {
      const open = { ...s.open }
      const card = open[sessionId]?.approvalId === approvalId ? open[sessionId] : null
      // Only the card it names: a later card may already be open (replay order).
      if (card) delete open[sessionId]
      // A call inside a script has no row of its own: its outcome is in the script's output.
      const outcomes = card && !card.inScript && toolCallId && OUTCOMES.has(outcome)
        ? { ...s.outcomes, [toolCallId]: { outcome, rule: strOrNull(data.rule), ruleError: strOrNull(data.rule_error) } }
        : s.outcomes
      return { open, outcomes }
    })
  },
}))

/** The open card of ``sessionId``, or ``null``. */
export function useOpenApproval(sessionId: string | null): ApprovalCard | null {
  return useApprovalStore((s) => (sessionId ? s.open[sessionId] ?? null : null))
}
