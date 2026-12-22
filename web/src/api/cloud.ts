/**
 * OpenAgentd Cloud account: the server's optional sign-in, as this computer
 * sees it. Guest is the default; every state here is read from
 * `GET /api/cloud/status`, and the POST routes only work from the computer
 * the server runs on (anyone else gets 403).
 *
 * In the desktop app the account is the built-in server's, whatever server
 * the window shows: every call goes there through the shell
 * (`desktop_cloud_call`), which adds that server's token. Elsewhere it is
 * the page's own server.
 */
import { apiBaseUrl } from './base-url'
import { parseDetailOrThrow } from './client/_shared'
import type { InvitePoll } from './phone-cloud'
import { isDesktopShell } from '@/lib/desktop-shell'

export type CloudNotice =
  | 'denied'
  | 'expired'
  | 'revoked'
  | 'deleted'
  | 'join_ended'
  | 'commit_mismatch'
  | 'confirm_mismatch'
  /** Scan to add: the number picked was not the phone's, so this computer left the account. */
  | 'wrong_number'
  | 'invite_invalid'
  | 'signed_out'
  | 'empty_account'
  | 'roles'
  | 'rate_limited'
  | 'too_many_pending'
  | 'device_limit'
  | 'device_exists'
  | 'account_closing'
  | 'account_unavailable'
  | 'unreachable'
  /** Recovery: that is not this account's recovery code. Nothing changed. */
  | 'wrong_recovery_code'
  | 'failed'

export type RelayState =
  | { state: 'connecting' }
  | { state: 'online' }
  | { state: 'paused'; until: number | null }
  /** Another copy of this computer (the same account keys) took the relay connection over. */
  | { state: 'taken_over' }
  | { state: 'offline' }
  /** Not used as a server: this computer runs no connector. */
  | { state: 'off' }

export type CloudStatus =
  /** `retry_after`: seconds to wait, with `rate_limited`. */
  | { state: 'guest'; notice: CloudNotice | null; retry_after?: number }
  /**
   * `add_link`: the scan code a phone of the account scans to add this
   * computer (a bearer secret, sent to this computer's own callers only).
   * Absent when the server made none.
   */
  | {
      state: 'signing_in'
      user_code: string
      url: string
      /** The same page, which returns to the app by itself (desktop app only). */
      return_url?: string
      fingerprint: string
      expires_in: number
      add_link?: string
      /** Signing in to recover the account with its recovery code (browser only). */
      recovering?: boolean
    }
  /** A new account: the recovery code is shown once, then groups `check` (1-based) are asked back. */
  | { state: 'recovery'; code?: string; check?: [number, number] }
  | { state: 'joining'; fingerprint: string; code: string | null }
  /** Claimed an invitation: the phone adds it once the person compares these. */
  | { state: 'invited'; fingerprint: string; kind: string | null }
  /** A phone scanned the code; the person taps Add there. */
  | { state: 'scanned'; fingerprint: string }
  /** The phone added this computer: the person picks its number. `choices` only for this computer. */
  | { state: 'confirming'; fingerprint: string; choices?: [string, string, string] }
  | {
      state: 'connected'
      fingerprint: string
      signer: boolean
      /** Its roles in the account; absent from an older server. */
      server?: boolean
      client?: boolean
      relay: RelayState
      sessions: number
      /** This computer just recovered the account, until `cloudRecoveredAck`. */
      recovered?: boolean
    }
  | { state: 'closing'; fingerprint: string; deletes_at: number | null }
  | { state: 'unavailable'; fingerprint: string }

/** What a device is used as: it serves sessions, opens them, or both. */
export interface Roles {
  server: boolean
  client: boolean
}

/** One device of the account, from this computer's verified roster. */
export interface CloudDevice {
  device_id: string
  fingerprint: string
  signer: boolean
  server: boolean
  client: boolean
  me: boolean
  kind: string | null
  /**
   * The name the account keeps for it (null: unnamed). Absent from an
   * older server, which does not know account names.
   */
  name?: string | null
  /**
   * A server's relay connection is open now (the cloud's word, may be a
   * little stale). null or absent: not a server, or the cloud did not say.
   */
  online?: boolean | null
}

/** A device asking to join, with the roles it asked for. */
export interface CloudPending {
  enrollment_id: string
  fingerprint: string
  country: string | null
  created_at: number | null
  expires_at: number | null
  kind: string | null
  server: boolean
  client: boolean
}

/** Both codes are known: what the approval sheet compares. */
export interface ApprovalView {
  code: string
  /** The roles it asked for: the approver may turn one off, never on. */
  server: boolean
  client: boolean
}

/** What the shell's `desktop_cloud_call` answers: the built-in server's reply. */
interface DesktopCloudAnswer {
  status: number
  body: string
}

/** An account call through the desktop shell, to the built-in server. */
async function desktopCloudFetch(path: string, method: 'GET' | 'POST', body: unknown, proof: string | undefined): Promise<Response> {
  const { invoke } = await import('@tauri-apps/api/core')
  let answer: DesktopCloudAnswer
  try {
    answer = await invoke<DesktopCloudAnswer>('desktop_cloud_call', { path, method, body: body ?? null, proof: proof ?? null })
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
  const text = answer.body === '' && answer.status === 204 ? null : answer.body
  return new Response(text, { status: answer.status, headers: { 'Content-Type': 'application/json' } })
}

async function cloudCall<T>(path: string, method: 'GET' | 'POST', body?: unknown, proof?: string): Promise<T> {
  const label = `${method} /cloud${path}`
  if (isDesktopShell()) {
    const res = await desktopCloudFetch(path, method, body, proof)
    if (!res.ok) await parseDetailOrThrow(res, label)
    return res.json()
  }
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (proof) headers[APPROVAL_HEADER] = proof
  const init: RequestInit = body === undefined ? { method, headers } : { method, headers, body: JSON.stringify(body) }
  const res = await fetch(`${apiBaseUrl()}/cloud${path}`, init)
  if (!res.ok) await parseDetailOrThrow(res, label)
  return res.json()
}

const cloudRequest = (path: string, method: 'GET' | 'POST', body?: unknown, proof?: string) =>
  cloudCall<CloudStatus>(path, method, body, proof)

/**
 * The desktop app's proof that the person approved a roster change
 * (`desktop/src-tauri/src/approval.rs`): this server refuses to add or
 * remove a device without it, so an agent's shell cannot.
 */
export const APPROVAL_HEADER = 'X-Agentd-Approval'
/** What the server says without the proof; shown as is where there is no app to give one. */
export const APPROVE_ELSEWHERE = 'Approve in the OpenAgentd app on this computer, or run agentd remote approve in Terminal.'
export const REMOVE_ELSEWHERE = 'Remove devices in the OpenAgentd app on this computer.'

export const getCloudStatus = () => cloudRequest('/status', 'GET')
/** The desktop app opens the browser on this computer, so the page can return to it. */
const withReturn = (roles: Roles) => (isDesktopShell() ? { ...roles, back: true } : roles)
/** Signs in asking for `roles`; on an empty account this computer creates it. */
export const cloudLogin = (roles: Roles) => cloudRequest('/login', 'POST', withReturn(roles))
/** Joins with an invitation link from another device. The link works like a password. */
export const cloudJoin = (link: string, roles: Roles) => cloudRequest('/join', 'POST', { link, ...roles })
/** Two groups of the recovery code typed back: creates the account. */
export const cloudConfirmRecovery = (first: string, second: string) => cloudRequest('/recovery', 'POST', { first, second })
export const getCloudDevices = () => cloudCall<CloudDevice[]>('/devices', 'GET')
export const getCloudPending = () => cloudCall<CloudPending[]>('/pending', 'GET')
/** Waits (up to 3 minutes) until both screens can show the code. */
export const cloudApproveBegin = (enrollmentId: string) =>
  cloudCall<ApprovalView>('/approve/begin', 'POST', { enrollment_id: enrollmentId })
export const cloudApproveConfirm = (enrollmentId: string, approver: boolean, roles: Roles, proof: string) =>
  cloudRequest('/approve/confirm', 'POST', { enrollment_id: enrollmentId, signer: approver, ...roles }, proof)
export const cloudApproveReject = (enrollmentId: string) =>
  cloudRequest('/approve/reject', 'POST', { enrollment_id: enrollmentId })
export const cloudRemoveDevice = (deviceId: string, proof: string) =>
  cloudRequest('/devices/remove', 'POST', { device_id: deviceId }, proof)
/** Names a device of the account (null: unnamed). This computer's own name also renames it as a server. */
export const cloudRenameDevice = (deviceId: string, name: string | null) =>
  cloudCall<{ device_id: string; name: string | null }>('/devices/name', 'POST', { device_id: deviceId, name })
/** Lets another device approve others too; the same kind of proof as `devices/remove`. */
/** The stable code of a refusal: the device named left the account (or never was in it). */
export const DEVICE_NOT_IN_ACCOUNT = 'device_not_in_account'

/** The `code` of an error from an account route whose detail carries one. */
export function cloudErrorCode(error: unknown): string | null {
  const detail = (error as { detail?: unknown } | null)?.detail
  return detail && typeof detail === 'object' && typeof (detail as { code?: unknown }).code === 'string' ? (detail as { code: string }).code : null
}

export const cloudMakeApprover = (deviceId: string, proof: string) =>
  cloudRequest('/devices/approver', 'POST', { device_id: deviceId }, proof)
/**
 * Recovers the account with its recovery code: this computer signs in in
 * the browser, then becomes the account's only device and approves the
 * next ones. The code works like a password.
 */
export const cloudRecover = (code: string, roles: Roles) => cloudRequest('/recover', 'POST', { code, ...withReturn(roles) })
/** The person read that the account was recovered. */
export const cloudRecoveredAck = () => cloudRequest('/recovered/ack', 'POST')
export const cloudLoginCancel = () => cloudRequest('/login/cancel', 'POST')
/** Scan to add: the number the person picked. One answer; a wrong one leaves the account. */
export const cloudPickNumber = (number: string) => cloudRequest('/number', 'POST', { number })
export const cloudLogout = () => cloudRequest('/logout', 'POST')

/**
 * The switch for direct sessions (spec 5.5): the account's devices connect
 * to this computer over the home network with their account keys. `port`
 * is set while it accepts them. Separate from network access (access key).
 */
export interface DirectSetting {
  on: boolean
  port: number | null
}
export const getDirectSetting = () => cloudCall<DirectSetting>('/direct/setting', 'GET')
export const setDirectSetting = (on: boolean) => cloudCall<DirectSetting>('/direct/setting', 'POST', { on })

/** An open invitation this computer shows. `link` is a bearer secret: [REDACTED] QR code's content. */
export interface CloudInviteView {
  link: string
  slot_id: string
  expires_at: number
}

/** Both need the desktop app's proof (`invite`): an agent's shell gets no link. */
export const cloudInviteStart = (proof: string) => cloudCall<CloudInviteView>('/invite/start', 'POST', undefined, proof)
export const cloudInvitePoll = (slotId: string, proof: string) =>
  cloudCall<InvitePoll>('/invite/poll', 'POST', { slot_id: slotId }, proof)
/** Adds the candidate the person checked; the same proof as `approve/confirm`. */
export const cloudInviteAdd = (enrollmentId: string, approver: boolean, roles: Roles, proof: string) =>
  cloudRequest('/invite/add', 'POST', { enrollment_id: enrollmentId, signer: approver, ...roles }, proof)
export const cloudInviteCancel = () => cloudRequest('/invite/cancel', 'POST')
/** What the server says to an invitation without the app's proof. */
export const INVITE_ELSEWHERE = 'Show invitations in the OpenAgentd app on this computer.'
