/**
 * Wording the desktop and phone Account pages share: the guest offer, the
 * sign-in instructions, the notices that explain why a device is a guest
 * again, and the closing / unavailable states. One place, so the two
 * pages never drift apart.
 *
 * The glossary (shared with account.openagentd.dev): the feature is
 * "Remote control"; a device joins by "Add a device" / "wants to join";
 * the 8 letters are the "sign-in code", the 6 digits the "matching code",
 * the 2 digits the "matching number"; a device is named by its "Device
 * ID"; "Can add devices" is the role; "access key" is only the local
 * network's.
 */
import type { ReactNode } from 'react'

import type { CloudNotice } from '@/api/cloud'
import { isAndroidDevice, thisDeviceName } from '@/lib/device-words'
import { formatCompactDate } from '@/utils/format'

/** The one name of the feature, wherever a person reads it (DESIGN.md, "Plain words"). */
export const FEATURE_NAME = 'Remote control'
/** The settings page that holds it: the account's computers and phones (under the Remote control heading). */
export const ACCOUNT_DEVICES_PAGE = 'Account devices'
/** The settings page of the computers reached without the account: this one, the ones added by address, the local network. */
export const LOCAL_SERVERS_PAGE = 'Local servers'
/** Where a phone gets the app: the page links the App Store and the Android guide. */
export const GET_APP_ADDRESS = 'openagentd.dev/mobile'
export const GET_APP_URL = `https://${GET_APP_ADDRESS}/`
/** The one expiry wording, wherever a code ran out. */
export const CODE_TIMED_OUT = 'This sign-in code timed out. Show a new one.'
/** The one wording for a matching number that was not the approver's. */
export const WRONG_NUMBER = "Not added: that wasn't the matching number. Try again."
/** The one wording for an add that stopped before it finished. */
export const JOIN_ENDED = 'Not added: it was cancelled or already used. Try again.'
/** The one wording of the signer role, wherever a person reads it. */
export const CAN_ADD_DEVICES = 'Can add devices'
/** A phone that cannot add devices tried to. The next step names who can. */
export const CANT_ADD_DEVICES = `This ${isAndroidDevice() ? 'phone' : 'iPhone'} can't add devices.`

/** The next step after "can't add devices": the devices that can, or the recovery code. */
export function cantAddNextStep(approverNames: string[]): string {
  if (approverNames.length === 0) return 'No device in your account can add devices. Use your recovery code to get back in.'
  const names = approverNames.length === 1
    ? approverNames[0]
    : `${approverNames.slice(0, -1).join(', ')} or ${approverNames[approverNames.length - 1]}`
  return `Add it from ${names}, or let this one add devices there. Lost them? Use your recovery code.`
}

/** The recovery code's file (Download on the recovery code step). */
export const RECOVERY_FILE_NAME = 'openagentd-recovery-code.txt'

/** What the downloaded file says: the code and what it is for, nothing about the account or the device. */
export function recoveryFileText(code: string): string {
  return [
    'OpenAgentd recovery code',
    '',
    code,
    '',
    'If you lose every device in your OpenAgentd account that can add devices, this code is the only way back in.',
    'Keep it somewhere safe, such as a password manager. OpenAgentd cannot recover it for you.',
    '',
  ].join('\n')
}

/** The three setup steps (`AccountSetup`), with the second named by what the account asks. */
export const SETUP_STEP_SIGN_IN = 'Sign in'
export const SETUP_STEP_SAVE_CODE = 'Recovery code'
/** Step 2 before the account has said which it asks. */
export const SETUP_STEP_ADD = 'Add device'
export const SETUP_STEP_APPROVE = 'Approve'
export const SETUP_STEP_DONE = 'Done'

/** The signed-out card on a computer, under "Use this computer from anywhere". */
export const SETUP_INTRO_COMPUTER = 'Sign in to open your sessions on this computer from your phone or another computer. Optional: everything works without an account.'
/** The signed-out card on a phone, under "Use your computers on this iPhone". */
export const SETUP_INTRO_PHONE = 'Sign in with the account your computer uses. Optional: everything works without an account.'

/** A phone's setup title, and its first screen's: "Use your computers on this iPad". */
export function welcomeTitle(self = thisDeviceName()): string {
  return `Use your computers on ${self === 'phone' ? 'this phone' : `this ${self}`}`
}

/** Under Sign in: what the button does. */
export const OPENS_BROWSER = 'Opens your browser'
/** Step 1, waiting for the browser. */
export const FINISH_IN_BROWSER = 'Finish signing in in your browser'
/** The same step where the page opens over the app (a phone's sign-in window). */
export const FINISH_SIGNING_IN = 'Finish signing in'
/** The one fallback when no device can approve. */
export const NO_APPROVER_LINK = 'No device to approve with? Use your recovery code'

/** Step 2 when the account has devices: where to approve this one. */
export function approveCopy(thisOne: string): string {
  return `Open OpenAgentd on a computer or phone that can add devices. It asks to add ${thisOne}.`
}


export interface NoticeCopy {
  title?: string
  body: string
  tone?: 'info' | 'warning'
}

export const NOTICES: Record<CloudNotice, NoticeCopy> = {
  expired: { body: CODE_TIMED_OUT },
  empty_account: {
    body: 'This account has no devices yet. Sign in again to set it up on this device.',
  },
  roles: { body: 'A device can only get the roles it asked for, and needs at least one.' },
  revoked: {
    title: 'This device was removed from your account.',
    body: 'It was signed out and keeps working on its own. Your local sessions and settings are unchanged.',
  },
  deleted: {
    title: 'Account deleted.',
    body: 'This device was signed out and keeps working on its own. Your local sessions and settings are unchanged.',
  },
  denied: { body: 'Sign-in was denied on the account page.' },
  commit_mismatch: { body: 'Not added. Try again.' },
  confirm_mismatch: {
    body: "Not added: the answer didn't match. Nothing was changed. Try again.",
    tone: 'warning',
  },
  wrong_number: { body: WRONG_NUMBER, tone: 'warning' },
  invite_invalid: { body: 'That is not an invitation link. Copy it again from the inviting device.' },
  join_ended: { body: JOIN_ENDED },
  signed_out: { body: 'Signed out. Local sessions and settings are unchanged.' },
  rate_limited: {
    body: 'OpenAgentd is getting too many requests from this network. Try again in a few minutes.',
    tone: 'warning',
  },
  too_many_pending: {
    body: '3 devices are already waiting to join; wait a few minutes or turn them down on a device that can add devices.',
    tone: 'warning',
  },
  device_limit: { body: 'Your account has 10 devices; remove one first.', tone: 'warning' },
  device_exists: { body: 'This device is already in your account or waiting to join. Sign in again to start over.' },
  account_closing: {
    title: 'Account scheduled for deletion.',
    body: 'To keep it, sign in at account.openagentd.dev and choose Keep account, then sign in here again.',
    tone: 'warning',
  },
  account_unavailable: {
    title: 'Account unavailable.',
    body: 'Contact OpenAgentd if this continues. Everything on this device keeps working.',
    tone: 'warning',
  },
  unreachable: { body: "Couldn't reach OpenAgentd. Check your network and try again.", tone: 'warning' },
  wrong_recovery_code: {
    title: "That recovery code doesn't match this account.",
    body: 'Nothing was changed. Check the code you saved and try again.',
    tone: 'warning',
  },
  failed: {
    body: "Couldn't sign in on this device. Sign in again to start over.",
    tone: 'warning',
  },
}

/** `45` → `45 seconds`, `60` → `1 minute`, `600` → `10 minutes`. */
function waitText(seconds: number): string {
  if (seconds <= 1) return 'a moment'
  if (seconds < 60) return `${Math.round(seconds)} seconds`
  if (seconds < 120) return '1 minute'
  return `${Math.ceil(seconds / 60)} minutes`
}

/** A guest's notice, with the wait the cloud asked for when it said one. */
export function noticeCopy(notice: CloudNotice, retryAfter?: number | null): NoticeCopy {
  const copy = NOTICES[notice]
  if (notice === 'rate_limited' && typeof retryAfter === 'number' && Number.isFinite(retryAfter) && retryAfter >= 0) {
    return { ...copy, body: `OpenAgentd is getting too many requests from this network. Try again in ${waitText(retryAfter)}.` }
  }
  return copy
}

/** `418207` → `418 207`. */
export const groupCode = (code: string) => (code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code)

export function Body({ children }: { children: ReactNode }) {
  return <div className="space-y-3 text-xs leading-relaxed text-(--color-text-2)">{children}</div>
}

export function ClosingCopy({ deletesAt }: { deletesAt: number | null }) {
  return (
    <p>
      <strong className="text-(--color-text)">
        Account scheduled for deletion
        {deletesAt !== null && ` on ${formatCompactDate(new Date(deletesAt))}`}.
      </strong>{' '}
      {FEATURE_NAME} is paused. To keep your account, sign in at account.openagentd.dev and choose Keep account.
      Everything here keeps working.
    </p>
  )
}

export function UnavailableCopy() {
  return (
    <p>
      <strong className="text-(--color-text)">Account unavailable.</strong> {FEATURE_NAME} is paused.
      Contact OpenAgentd if this continues; this device keeps checking now and then. Everything here
      keeps working.
    </p>
  )
}
