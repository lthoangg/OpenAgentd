/**
 * Tool calls waiting for the user's approval, as the server announces them
 * (``approval_requested`` / ``approval_resolved`` on the session stream;
 * ``appv3/crates/agent/src/approvals.rs``).
 *
 * One card per session is open at a time; ``waiting`` says how many more
 * calls queue behind it. A reconnect replays the turn's events, so the card
 * comes back with them. How each answered call ended is the server's mark
 * on its transcript row (``extra.permission``).
 */
import { create } from 'zustand'

export type ApprovalReason =
  | { kind: 'rule'; rule: string }
  /** The command runs something its text does not show, so no rule can cover it. */
  | { kind: 'unclear' }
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

type State = {
  /** The open card of each session, by session id. */
  open: Record<string, ApprovalCard>
  requested: (data: Record<string, unknown>) => void
  resolved: (data: Record<string, unknown>) => void
  /** The turn ended: nothing of it can still wait (a restart ends cards with no event). */
  turnEnded: (sessionId: string) => void
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

function reasonsOf(v: unknown): ApprovalReason[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((r): ApprovalReason[] => {
    if (!r || typeof r !== 'object') return []
    const o = r as Record<string, unknown>
    if (o.kind === 'rule' && typeof o.rule === 'string') return [{ kind: 'rule', rule: o.rule }]
    if (o.kind === 'unclear') return [{ kind: 'unclear' }]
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

export const useApprovalStore = create<State>()((set) => ({
  open: {},
  requested: (data) => {
    const card = cardOf(data)
    if (!card) return
    set((s) => ({ open: { ...s.open, [card.sessionId]: card } }))
  },
  resolved: (data) => {
    const sessionId = str(data.session_id)
    const approvalId = str(data.approval_id)
    set((s) => {
      // Only the card it names: a later card may already be open (replay order).
      if (s.open[sessionId]?.approvalId !== approvalId) return s
      const open = { ...s.open }
      delete open[sessionId]
      return { open }
    })
  },
  turnEnded: (sessionId) => {
    set((s) => {
      if (!s.open[sessionId]) return s
      const open = { ...s.open }
      delete open[sessionId]
      return { open }
    })
  },
}))

/** The open card of ``sessionId``, or ``null``. */
export function useOpenApproval(sessionId: string | null): ApprovalCard | null {
  return useApprovalStore((s) => (sessionId ? s.open[sessionId] ?? null : null))
}
