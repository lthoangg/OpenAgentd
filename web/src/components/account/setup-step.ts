/**
 * Remote control setup as three steps, the same on a computer and a phone:
 * Sign in → Add this device → Done (`AccountSetup` draws them). The account
 * decides the second step: a new account saves its recovery code, an
 * account that has devices approves this one on one of them.
 *
 * `setupStep` reads a status (the desktop's `CloudStatus` or the phone's
 * `PhoneCloudStatus`; their states are the same words). Done follows only
 * a setup that ran on the same screen, which the screen remembers (on a
 * computer, `pairing-ui-state`).
 */

/** What `setupStep` reads: the state, and whether a browser sign-in recovers the account. */
export interface SetupStatus {
  state: string
  recovering?: boolean
}

export type SetupStep =
  | { step: 1; kind: 'signed_out' }
  /** The browser has the sign-in; `recovering` when it finishes a recovery. */
  | { step: 1; kind: 'browser'; recovering: boolean }
  | { step: 2; kind: 'recovery_code' }
  /** Signed in to an account with devices: one of them adds this one. */
  | { step: 2; kind: 'approve' }
  /** Claimed an invitation: the device that showed it adds this one. */
  | { step: 2; kind: 'invited' }
  /** A phone scanned this device's code (a computer started from `agentd remote login`): Add there. */
  | { step: 2; kind: 'scanned' }
  | { step: 2; kind: 'pick_number' }
  | { step: 3; kind: 'done' }

/** The setup step a status shows, or null where the account has its own page (signed in, closing, unavailable). */
export function setupStep(status: SetupStatus, done = false): SetupStep | null {
  switch (status.state) {
    case 'guest': return { step: 1, kind: 'signed_out' }
    case 'signing_in': return { step: 1, kind: 'browser', recovering: status.recovering === true }
    case 'recovery': return { step: 2, kind: 'recovery_code' }
    case 'joining': return { step: 2, kind: 'approve' }
    case 'invited': return { step: 2, kind: 'invited' }
    case 'scanned': return { step: 2, kind: 'scanned' }
    case 'confirming': return { step: 2, kind: 'pick_number' }
    case 'connected': return done ? { step: 3, kind: 'done' } : null
    default: return null
  }
}
