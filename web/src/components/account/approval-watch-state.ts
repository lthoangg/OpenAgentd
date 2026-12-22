import type { CloudPending } from '@/api/cloud'
import { defineMachine } from '@/utils/machine'

/**
 * The desktop's watch for devices waiting to join the account
 * (``DesktopApprovalWatcher``).
 *
 * - ``off``: this computer does not approve for the account (or is not
 *   connected), so nothing is asked.
 * - ``watching``: asking every few seconds. ``seen`` is every request already
 *   handled (notified, and prompted or queued), so a request is prompted once.
 * - ``prompting`` / ``reviewing``: the prompt, or the approval sheet, is for
 *   ``row``. ``later`` holds requests that arrived meanwhile and have not
 *   been prompted: "Not now" or closing the sheet moves on to the newest of
 *   them, so a new approval is never lost behind the one on screen.
 * - ``forbidden``: the server answered 403 (a window on another computer's
 *   server, whose account routes answer only that computer): stop asking.
 *   Losing the signer role resets it, and so does the seen list.
 */
export type ApprovalWatch =
  | { kind: 'off' }
  | { kind: 'forbidden' }
  | { kind: 'watching'; seen: readonly string[] }
  | { kind: 'prompting'; seen: readonly string[]; row: CloudPending; later: readonly CloudPending[] }
  | { kind: 'reviewing'; seen: readonly string[]; row: CloudPending; later: readonly CloudPending[] }

export type ApprovalWatchEvent =
  /** This computer is connected and approves devices. */
  | { type: 'connect' }
  /** It stopped (signed out, role removed): forget what was seen and any 403. */
  | { type: 'disconnect' }
  /** A read of the waiting requests. */
  | { type: 'rows'; rows: readonly CloudPending[] }
  | { type: 'forbidden' }
  | { type: 'notNow' }
  | { type: 'review' }
  /** The approval sheet closed. */
  | { type: 'closeSheet' }

export const NOT_WATCHING: ApprovalWatch = { kind: 'off' }

type Listening = Extract<ApprovalWatch, { seen: readonly string[] }>

/** Requests in ``rows`` this watch has not handled yet, oldest first. */
export function freshRows(s: ApprovalWatch, rows: readonly CloudPending[]): CloudPending[] {
  if (!('seen' in s)) return []
  return rows.filter((row) => !s.seen.includes(row.enrollment_id))
}

/** The request the person is asked about, if any. */
export const promptRow = (s: ApprovalWatch): CloudPending | null => (s.kind === 'prompting' ? s.row : null)
export const reviewRow = (s: ApprovalWatch): CloudPending | null => (s.kind === 'reviewing' ? s.row : null)
/** The pending query runs: connected and not refused. */
export const isAsking = (s: ApprovalWatch): boolean => s.kind !== 'off' && s.kind !== 'forbidden'

/** The prompt for the newest of ``later``, or back to watching. */
function next(s: Listening, later: readonly CloudPending[]): ApprovalWatch {
  const row = later.at(-1)
  if (!row) return { kind: 'watching', seen: s.seen }
  return { kind: 'prompting', seen: s.seen, row, later: later.slice(0, -1) }
}

function read(s: Listening, rows: readonly CloudPending[]): { seen: string[]; later: CloudPending[] } {
  const fresh = freshRows(s, rows)
  const open = new Set(rows.map((row) => row.enrollment_id))
  const later = 'later' in s ? s.later : []
  return {
    seen: [...s.seen, ...fresh.map((row) => row.enrollment_id)],
    // A request that ended (approved elsewhere, rejected, expired) leaves the queue.
    later: [...later, ...fresh].filter((row) => open.has(row.enrollment_id)),
  }
}

export const approvalWatchMachine = defineMachine<ApprovalWatch, ApprovalWatchEvent>('approval watch', {
  off: { connect: () => ({ kind: 'watching', seen: [] }) },
  forbidden: { disconnect: () => NOT_WATCHING },
  watching: {
    disconnect: () => NOT_WATCHING,
    forbidden: () => ({ kind: 'forbidden' }),
    rows: (s, e) => {
      const { seen, later } = read(s, e.rows)
      return next({ ...s, seen }, later)
    },
  },
  prompting: {
    disconnect: () => NOT_WATCHING,
    forbidden: () => ({ kind: 'forbidden' }),
    rows: (s, e) => {
      const { seen, later } = read(s, e.rows)
      const shown = e.rows.some((row) => row.enrollment_id === s.row.enrollment_id)
      // The request on screen ended: its prompt closes, and the next one takes its place.
      return shown ? { ...s, seen, later } : next({ ...s, seen }, later)
    },
    notNow: (s) => next(s, s.later),
    review: (s) => ({ kind: 'reviewing', seen: s.seen, row: s.row, later: s.later }),
  },
  reviewing: {
    disconnect: () => NOT_WATCHING,
    // The sheet is open on its request; a refusal found now ends with the sheet.
    forbidden: (s) => s,
    rows: (s, e) => {
      const { seen, later } = read(s, e.rows)
      return { ...s, seen, later }
    },
    closeSheet: (s) => next(s, s.later),
  },
})
