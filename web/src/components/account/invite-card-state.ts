import type { InviteCandidate, InvitePoll, InviteView } from '@/api/phone-cloud'
import { defineMachine } from '@/utils/machine'

/**
 * One "Add a device" invitation (``InviteCard``), from asking for it to the
 * device being added or the card going away. Folding the card is not a move.
 *
 * - ``unstarted``: no invitation asked for yet. A phone asks at once, and
 *   so does a computer whose card an explicit click opened; the setup's
 *   Done step shows one passively, with its own action.
 * - ``starting``: asked; nothing to show yet.
 * - ``unavailable``: the ask failed; only Cancel is left.
 * - ``open``: the invitation is showing (``step``: QR code, the link's
 *   warning, the link, or the matching code) and is looked at every few
 *   seconds; ``candidate`` is a device that proved the secret, waiting for Add;
 *   ``reviewing``: its question, in a dialog of its own, is on screen.
 * - ``app``: the card shows where to get the app instead (the download QR);
 *   the invitation it replaced was cancelled when it was chosen, and
 *   "Show a new code" asks for a fresh one.
 * - ``adding``: the person tapped Add; looking stops until it answers.
 * - ``added``: done. Closing must not cancel the spent invitation.
 * - ``ended``: the server ended it (two devices proved it, or it expired).
 * - ``closed``: closed, left, or (a phone) sent to the background.
 *
 * The caller runs the effects: it asks for an invitation on ``start``,
 * cancels it on a move into ``closed`` from a state that had one in play
 * (``cancelsOnClose``), and cancels again an invitation that arrives after
 * the card left.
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

export type InviteCardState =
  | { kind: 'unstarted' }
  | { kind: 'starting' }
  | { kind: 'unavailable'; error: string }
  | ({ kind: 'open'; candidate: InviteCandidate | null; reviewing: boolean } & Showing)
  | { kind: 'app' }
  | ({ kind: 'adding'; candidate: InviteCandidate } & Showing)
  | { kind: 'added' }
  | { kind: 'ended'; end: InviteEnd }
  | { kind: 'closed' }

export type InviteCardEvent =
  | { type: 'start' }
  | { type: 'started'; invite: InviteView }
  | { type: 'start_failed'; message: string }
  | { type: 'polled'; poll: InvitePoll }
  | { type: 'poll_failed'; message: string }
  | { type: 'go'; step: InviteStep }
  | { type: 'copied' }
  | { type: 'review' }
  /** Its question was closed without an answer: the device goes on waiting. */
  | { type: 'review_closed' }
  | { type: 'add'; candidate: InviteCandidate }
  | { type: 'add_answered'; added: boolean }
  | { type: 'add_failed'; message: string }
  | { type: 'reject' }
  | { type: 'reject_failed'; message: string }
  /** Shows where to get the app instead: the caller cancels the invitation it replaces. */
  | { type: 'get_app' }
  | { type: 'close' }

export const INVITE_UNSTARTED: InviteCardState = { kind: 'unstarted' }

type Open = Extract<InviteCardState, { kind: 'open' }>

const start = (): InviteCardState => ({ kind: 'starting' })
const close = (): InviteCardState => ({ kind: 'closed' })
/** The answer to something the card has moved past: it changes nothing. */
const late = (s: InviteCardState): InviteCardState => s

const polled = (s: Open, poll: InvitePoll): InviteCardState => {
  // The question on screen is about one device: another taking its place closes it.
  if (poll.state === 'candidate') {
    return { ...s, candidate: poll.candidate, reviewing: s.reviewing && s.candidate?.enrollment_id === poll.candidate.enrollment_id }
  }
  if (poll.state === 'waiting') return { ...s, candidate: null, reviewing: false }
  return { kind: 'ended', end: poll.state }
}

export const inviteCardMachine = defineMachine<InviteCardState, InviteCardEvent>('invite card', {
  unstarted: { start, close },
  starting: {
    started: (_s, e) => ({ kind: 'open', invite: e.invite, step: 'qr', candidate: null, reviewing: false, copied: false, error: null }),
    start_failed: (_s, e) => ({ kind: 'unavailable', error: e.message }),
    close,
  },
  unavailable: { close },
  open: {
    polled: (s, e) => polled(s, e.poll),
    poll_failed: (s, e) => ({ ...s, error: e.message }),
    go: (s, e) => ({ ...s, step: e.step }),
    copied: (s) => ({ ...s, copied: true }),
    review: (s) => (s.candidate ? { ...s, reviewing: true, error: null } : s),
    review_closed: (s) => ({ ...s, reviewing: false }),
    add: (s, e) => ({ ...s, kind: 'adding', candidate: e.candidate, error: null }),
    reject: (s) => ({ ...s, candidate: null, reviewing: false, error: null }),
    reject_failed: (s, e) => ({ ...s, error: e.message }),
    get_app: () => ({ kind: 'app' }),
    close,
  },
  app: {
    start,
    // A look that set off before the swap, answered after it.
    polled: late,
    poll_failed: late,
    close,
  },
  adding: {
    // Not added (Face ID or Touch ID was cancelled): the candidate waits again.
    add_answered: (s, e) => (e.added ? { kind: 'added' } : { ...s, kind: 'open', reviewing: true }),
    // Every candidate is checked again before adding; it may have cancelled.
    add_failed: (s, e) => ({ ...s, kind: 'open', candidate: null, reviewing: false, error: e.message }),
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
    // A second close: the button, the unmount, the background.
    close: late,
    // An invitation that arrives after the card left: the caller cancels it.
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

/**
 * Closing from this state cancels the invitation: not before one was asked
 * for, not after Add, not once ``app`` gave it up, and only once.
 */
export const cancelsOnClose = (s: InviteCardState): boolean =>
  s.kind !== 'unstarted' && s.kind !== 'added' && s.kind !== 'closed' && s.kind !== 'app'

/** The invitation to look at every few seconds, or null while nothing must look. */
export const invitePolled = (s: InviteCardState): InviteView | null => (s.kind === 'open' ? s.invite : null)

/** The device whose question is on screen, while it is asked or added. */
export const inviteReviewed = (s: InviteCardState): InviteCandidate | null =>
  s.kind === 'adding' ? s.candidate : s.kind === 'open' && s.reviewing ? s.candidate : null

/** The error under the body. */
export const inviteError = (s: InviteCardState): string | null =>
  s.kind === 'unavailable' || s.kind === 'open' || s.kind === 'adding' ? s.error : null
