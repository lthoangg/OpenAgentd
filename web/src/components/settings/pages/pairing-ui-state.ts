import type { CloudPending, CloudStatus } from '@/api/cloud'
import { defineMachine } from '@/utils/machine'

/**
 * What the Remote control page has open besides the account status: the
 * setup's Done step, a sheet, and the sign-out question. Each belongs to
 * one screen, so it lives inside that screen's state and goes when the
 * screen does: a sheet never outlives the signed-in page it opened on.
 * The setup's own folds (More options, the recovery code) are
 * `AccountSetup`'s.
 *
 * The screen follows the account status (``status`` events); the rest are
 * the person's moves on that screen.
 */
export type PairingSheet = { kind: 'none' } | { kind: 'add' } | { kind: 'review'; row: CloudPending }

export type PairingUi =
  /** No status yet, or one with nothing to open (unavailable). */
  | { kind: 'none' }
  /** Signed out, or a setup under way (`underWay`: past signed out). */
  | { kind: 'setup'; underWay: boolean }
  /** `done`: a setup on this page just ended here; Done shows until it is closed. */
  | { kind: 'connected'; sheet: PairingSheet; signOut: boolean; done: boolean }
  | { kind: 'closing'; signOut: boolean }

export type PairingEvent =
  | { type: 'status'; status: CloudStatus }
  | { type: 'sheet'; sheet: PairingSheet }
  | { type: 'signOut'; open: boolean }
  | { type: 'doneSeen' }

export const PAIRING_NONE: PairingUi = { kind: 'none' }
const NO_SHEET: PairingSheet = { kind: 'none' }

const UNDER_WAY = new Set<CloudStatus['state']>(['signing_in', 'recovery', 'joining', 'invited', 'scanned', 'confirming'])

/** The screen a status shows; the same screen keeps what it has open. */
function onStatus(ui: PairingUi, status: CloudStatus): PairingUi {
  const state = status.state
  if (state === 'guest' || UNDER_WAY.has(state)) {
    const underWay = state !== 'guest'
    return ui.kind === 'setup' && ui.underWay === underWay ? ui : { kind: 'setup', underWay }
  }
  if (state === 'connected') {
    if (ui.kind === 'connected') return ui
    return { kind: 'connected', sheet: NO_SHEET, signOut: false, done: ui.kind === 'setup' && ui.underWay }
  }
  // The sign-out question carries over: Sign out is offered on both.
  if (state === 'closing') return ui.kind === 'closing' ? ui : { kind: 'closing', signOut: ui.kind === 'connected' && ui.signOut }
  return ui.kind === 'none' ? ui : PAIRING_NONE
}

export const pairingMachine = defineMachine<PairingUi, PairingEvent>('cloud pairing ui', {
  none: {
    status: (s, e) => onStatus(s, e.status),
    // The sign-out question closes after the account it asked about is gone.
    signOut: (s) => s,
  },
  setup: {
    status: (s, e) => onStatus(s, e.status),
    // As above: signing out lands here before the question closes.
    signOut: (s) => s,
  },
  connected: {
    status: (s, e) => onStatus(s, e.status),
    sheet: (s, e) => ({ ...s, sheet: e.sheet }),
    signOut: (s, e) => ({ ...s, signOut: e.open }),
    doneSeen: (s) => ({ ...s, done: false }),
  },
  closing: {
    status: (s, e) => onStatus(s, e.status),
    signOut: (s, e) => ({ ...s, signOut: e.open }),
  },
})

export const pairingStep = (ui: PairingUi, event: PairingEvent): PairingUi => pairingMachine.transition(ui, event)

/** Reads for the page, each false or empty on any other screen. */
export const sheetOf = (ui: PairingUi): PairingSheet => (ui.kind === 'connected' ? ui.sheet : NO_SHEET)
export const signOutAsked = (ui: PairingUi) => (ui.kind === 'connected' || ui.kind === 'closing') && ui.signOut
export const setupDone = (ui: PairingUi) => ui.kind === 'connected' && ui.done
