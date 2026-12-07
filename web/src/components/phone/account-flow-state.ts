import { defineMachine } from '@/utils/machine'

/**
 * The Computers screen's Account sheet and what it was opened for
 * (``ServersScreen``):
 *
 * - ``open``: the person opened it from the Account row.
 * - ``joining``: a scanned invitation; once the phone is in the account
 *   the sheet closes onto its computers.
 * - ``adding``: a computer's sign-in code scanned before this phone could
 *   approve devices. The sheet signs the phone in; once it is connected,
 *   Add this computer opens with ``link`` (the caller's effect). Closing the
 *   sheet before a sign-in started drops it; after, it keeps waiting with
 *   the sheet down (``sheet: false``).
 *
 * ``leftGuest``: the account has been past guest since the scan, so a
 * return to guest means the sign-in was cancelled or denied (the phone
 * joining from guest passes through it first).
 *
 * ``account`` events come when the account's state changes; a scan says
 * whether the account had left guest when it was made.
 */
export type AccountFlow =
  | { kind: 'closed' }
  | { kind: 'open' }
  | { kind: 'joining'; leftGuest: boolean }
  | { kind: 'adding'; link: string; leftGuest: boolean; sheet: boolean }

export type AccountFlowEvent =
  | { type: 'open' }
  /** ``guest``: the account is still a guest, so no sign-in has started. */
  | { type: 'close'; guest: boolean }
  | { type: 'scan_invite'; leftGuest: boolean }
  | { type: 'scan_add'; link: string; leftGuest: boolean }
  | { type: 'account'; state: string }

export const ACCOUNT_CLOSED: AccountFlow = { kind: 'closed' }
const OPEN: AccountFlow = { kind: 'open' }

const scanInvite = (_s: AccountFlow, e: Extract<AccountFlowEvent, { type: 'scan_invite' }>): AccountFlow =>
  ({ kind: 'joining', leftGuest: e.leftGuest })
const scanAdd = (_s: AccountFlow, e: Extract<AccountFlowEvent, { type: 'scan_add' }>): AccountFlow =>
  ({ kind: 'adding', link: e.link, leftGuest: e.leftGuest, sheet: true })
/** Nothing waits on the account: its changes do not move the sheet. */
const unmoved = (s: AccountFlow): AccountFlow => s

export const accountFlowMachine = defineMachine<AccountFlow, AccountFlowEvent>('account flow', {
  closed: {
    open: () => OPEN,
    // The sheet closing as it animates out, after a move already closed it.
    close: unmoved,
    scan_invite: scanInvite,
    scan_add: scanAdd,
    account: unmoved,
  },
  open: {
    open: unmoved,
    close: () => ACCOUNT_CLOSED,
    scan_invite: scanInvite,
    scan_add: scanAdd,
    account: unmoved,
  },
  joining: {
    open: unmoved,
    close: () => ACCOUNT_CLOSED,
    scan_invite: scanInvite,
    scan_add: scanAdd,
    account: (s, e) => {
      if (e.state === 'connected') return ACCOUNT_CLOSED
      // Back to guest after it left: the join was cancelled; the sheet stays.
      if (e.state === 'guest') return s.leftGuest ? OPEN : s
      return s.leftGuest ? s : { ...s, leftGuest: true }
    },
  },
  adding: {
    open: (s) => (s.sheet ? s : { ...s, sheet: true }),
    // Closed before any sign-in started: the person gave up on adding it.
    close: (s, e) => (e.guest ? ACCOUNT_CLOSED : { ...s, sheet: false }),
    // A second invitation while it waits: the scanned computer still comes first.
    scan_invite: (s) => (s.sheet ? s : { ...s, sheet: true }),
    scan_add: scanAdd,
    account: (s, e) => {
      if (e.state === 'connected') return ACCOUNT_CLOSED
      if (e.state === 'guest') return s.leftGuest ? (s.sheet ? OPEN : ACCOUNT_CLOSED) : s
      return s.leftGuest ? s : { ...s, leftGuest: true }
    },
  },
})

/** Whether the Account sheet is up. */
export const accountSheetOpen = (s: AccountFlow): boolean =>
  s.kind === 'open' || s.kind === 'joining' || (s.kind === 'adding' && s.sheet)

/** The scanned computer waiting for this phone to sign in, or ``null``. */
export const pendingAddLink = (s: AccountFlow): string | null => (s.kind === 'adding' ? s.link : null)
