import type { InviteCandidate, InvitePoll, InviteView } from '@/api/phone-cloud'
import { defineMachine } from '@/utils/machine'

/**
 * One "Add a device" sheet's invitation (``InviteSheet``), from asking for
 * it to the device being added or the sheet going away.
 *
 * - ``unstarted``: no invitation asked for yet; a computer shows where to
 *   get the app here, a phone asks at once.
 * - ``starting``: asked; nothing to show yet.
 * - ``unavailable``: the ask failed; only Cancel is left.
 * - ``open``: the invitation is showing (``step``: QR code, the link's
 *   warning, the link, or the matching code) and is looked at every few
 *   seconds; ``candidate`` is a device that proved the secret, waiting for Add.
 * - ``adding``: the person tapped Add; looking stops until it answers.
 * - ``added``: done. Closing must not cancel the spent invitation.
 * - ``ended``: the server ended it (two devices proved it, or it expired).
 * - ``closed``: closed, left, or (a phone) sent to the background.
 *
 * The caller runs the effects: it asks for an invitation on ``start``,
 * cancels it on a move into ``closed`` from a state that had one in play
 * (``cancelsOnClose``), and cancels again an invitation that arrives after
 * the sheet closed.
 */
type InviteStep = 'qr' | 'link-warning' | 'link' | 'code'
type InviteEnd = 'compromised' | 'ended'

interface Showing {
  invite: InviteView
  step: InviteStep
  /** The link was copied to the clipboard. */
  copied: boolean
  /** Why the last look, Add, or "Not this one" failed. */
  error: string | null
}

export type InviteSheetState =
  | { kind: 'unstarted' }
  | { kind: 'starting' }
  | { kind: 'unavailable'; error: string }
  | ({ kind: 'open'; candidate: InviteCandidate | null } & Showing)
  | ({ kind: 'adding'; candidate: InviteCandidate } & Showing)
  | { kind: 'added' }
  | { kind: 'ended'; end: InviteEnd }
  | { kind: 'closed' }

export type InviteSheetEvent =
  | { type: 'start' }
  | { type: 'started'; invite: InviteView }
  | { type: 'start_failed'; message: string }
  | { type: 'polled'; poll: InvitePoll }
  | { type: 'poll_failed'; message: string }
  | { type: 'go'; step: InviteStep }
  | { type: 'copied' }
  | { type: 'add'; candidate: InviteCandidate }
  | { type: 'add_answered'; added: boolean }
  | { type: 'add_failed'; message: string }
  | { type: 'reject' }
  | { type: 'reject_failed'; message: string }
  | { type: 'close' }

export const INVITE_UNSTARTED: InviteSheetState = { kind: 'unstarted' }

type Open = Extract<InviteSheetState, { kind: 'open' }>

const start = (): InviteSheetState => ({ kind: 'starting' })
const close = (): InviteSheetState => ({ kind: 'closed' })
/** The answer to something the sheet has moved past: it changes nothing. */
const late = (s: InviteSheetState): InviteSheetState => s

const polled = (s: Open, poll: InvitePoll): InviteSheetState => {
  if (poll.state === 'candidate') return { ...s, candidate: poll.candidate }
  if (poll.state === 'waiting') return { ...s, candidate: null }
  return { kind: 'ended', end: poll.state }
}

export const inviteSheetMachine = defineMachine<InviteSheetState, InviteSheetEvent>('invite sheet', {
  unstarted: { start, close },
  starting: {
    started: (_s, e) => ({ kind: 'open', invite: e.invite, step: 'qr', candidate: null, copied: false, error: null }),
    start_failed: (_s, e) => ({ kind: 'unavailable', error: e.message }),
    close,
  },
  unavailable: { close },
  open: {
    polled: (s, e) => polled(s, e.poll),
    poll_failed: (s, e) => ({ ...s, error: e.message }),
    go: (s, e) => ({ ...s, step: e.step }),
    copied: (s) => ({ ...s, copied: true }),
    add: (s, e) => ({ ...s, kind: 'adding', candidate: e.candidate, error: null }),
    reject: (s) => ({ ...s, candidate: null, error: null }),
    reject_failed: (s, e) => ({ ...s, error: e.message }),
    close,
  },
  adding: {
    // Not added (Face ID or Touch ID was cancelled): the candidate waits again.
    add_answered: (s, e) => (e.added ? { kind: 'added' } : { ...s, kind: 'open' }),
    // Every candidate is checked again before adding; it may have cancelled.
    add_failed: (s, e) => ({ ...s, kind: 'open', candidate: null, error: e.message }),
    // A look that set off before Add, answered before it stopped.
    polled: late,
    poll_failed: late,
    copied: late,
    reject_failed: late,
    close,
  },
  added: {
    // The parent's close and the unmount that follow Add.
    close: late,
    polled: late,
    poll_failed: late,
    copied: late,
    reject_failed: late,
  },
  ended: {
    start,
    polled: late,
    poll_failed: late,
    copied: late,
    reject_failed: late,
    close,
  },
  closed: {
    // A second close: the dialog's own, the unmount, the background.
    close: late,
    // An invitation that arrives after the sheet closed: the caller cancels it.
    started: late,
    start_failed: late,
    polled: late,
    poll_failed: late,
    copied: late,
    add_answered: late,
    add_failed: late,
    reject_failed: late,
  },
})

/** Closing from this state cancels the invitation: not before one was asked for, not after Add, and only once. */
export const cancelsOnClose = (s: InviteSheetState): boolean => s.kind !== 'unstarted' && s.kind !== 'added' && s.kind !== 'closed'

/** The invitation to look at every few seconds, or null while the sheet must not look. */
export const invitePolled = (s: InviteSheetState): InviteView | null => (s.kind === 'open' ? s.invite : null)

/** The error under the sheet's body. */
export const inviteError = (s: InviteSheetState): string | null =>
  s.kind === 'unavailable' || s.kind === 'open' || s.kind === 'adding' ? s.error : null
