/**
 * Remote control on Settings → Devices — this computer's optional account.
 * Guest is the default and is never blocked or nagged.
 *
 * Signed out: one sentence, **Sign in**, and the roles folded under it
 * ("Use as", both on). The sign-in step leads with the browser way (the
 * sign-in code and Device ID), which is all a first device needs: on an
 * empty account this computer creates it (after the recovery code). Beside
 * it, for an account that already has a phone, the QR code a phone scans;
 * the person then picks the matching number here. Otherwise a device that
 * can add devices approves it after comparing the matching code. The rest
 * sits under **Other ways to sign in**: an invitation link, and the
 * recovery code for an account whose only approving device is lost.
 *
 * Signed in: one list of the account's devices (`DeviceRows`), this
 * computer first with Sign out; its status, key, role and remote sessions
 * are under its Details. A computer that approves devices adds and removes
 * them, approves pending requests with the code and Touch ID, and lets
 * another device approve too; a note says when it is the only one that can,
 * and signing it out asks for another first (`SignOutDialog`).
 * Only this computer may change its account; anyone else (a phone viewing a
 * remote server, a window on another computer) sees the status and where
 * to change it.
 */
import { useReducer, useState, type ReactNode } from 'react'

import { APPROVE_ELSEWHERE, REMOVE_ELSEWHERE, cloudRenameDevice, type CloudPending, type CloudStatus, type RelayState } from '@/api/cloud'
import { deviceLabel, pendingLabel } from '@/api/phone-cloud'
import { DesktopAddDeviceSheet } from '@/components/account/DesktopAddDeviceSheet'
import { DesktopApprovalSheet } from '@/components/account/DesktopApprovalSheet'
import { DeviceRows, type ListedDevice } from '@/components/account/DeviceRows'
import { RecoveredNote, RecoverWithCode } from '@/components/account/RecoverWithCode'
import { RecoveryStep } from '@/components/account/RecoveryStep'
import { COMPUTER_ROLES, RolesChoice, rolesAsked, type Roles } from '@/components/account/RolesChoice'
import { SignOutDialog } from '@/components/account/SignOutDialog'
import { ApiValidationError } from '@/api/client/_shared'
import { ErrorDetails } from '@/components/ui/error-details'
import { ConnectQrCode } from '@/components/ConnectQrCode'
import {
  Body,
  ClosingCopy,
  DEVICES_PAGE,
  FEATURE_NAME,
  GUEST_DESCRIPTION,
  groupCode,
  JOINING_COPY,
  noticeCopy,
  PICK_NUMBER,
  SCANNED_COPY,
  ScanCodeCopy,
  SigningInCopy,
  UnavailableCopy,
} from '@/components/settings/pages/remote-copy'
import { SettingsLoadError } from '@/components/settings/SettingsPage'
import { InvitedCopy, JoinWithLink } from '@/components/settings/pages/join-with-link'
import {
  PAIRING_NONE,
  codeOpen,
  linkOpen,
  otherWaysOpen,
  pairingStep,
  sheetOf,
  signOutAsked,
} from '@/components/settings/pages/pairing-ui-state'
import { Button, buttonVariants } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { Collapsible } from '@/components/ui/collapsible'
import { InlineCode } from '@/components/ui/inline-code'
import { FoldChevron } from '@/components/ui/link-row'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { useAppStatusWithNames } from '@/lib/account-computers'
import { BUILT_IN_NAME_KEY, computerNameKey } from '@/lib/app-backend'
import { canApproveHere } from '@/lib/approval-proof'
import { renameAccountComputer, renameAccountDevice, renameComputerInUse, renameHintFor, serverInUseKeepsName } from '@/lib/computer-rename'
import { isDesktopShell } from '@/lib/desktop-shell'
import { formatCompactUpcoming } from '@/utils/format'
import {
  useCloudCancelMutation,
  useCloudConfirmRecovery,
  useCloudDevicesQuery,
  useCloudJoinMutation,
  useCloudLoginMutation,
  useCloudLogoutMutation,
  useCloudMakeApprover,
  useCloudPendingQuery,
  useCloudPickNumber,
  useCloudRecover,
  useCloudRecoveredAck,
  useCloudRemoveDevice,
  useCloudStatusQuery,
} from '@/queries/cloud'

function relayText(relay: RelayState): string {
  switch (relay.state) {
    case 'online':
      return 'Reachable from your devices'
    case 'connecting':
      return 'Connecting…'
    case 'offline':
      return 'Offline, retrying'
    case 'off':
      return 'Your other devices cannot open it'
    case 'taken_over':
      return 'Another copy of this computer is using its account. Retrying every few minutes'
    case 'paused': {
      // "until 23:59" today, "until Tue 00:00" later; nothing once the time has passed.
      const when = relay.until === null ? '' : formatCompactUpcoming(new Date(relay.until).toISOString())
      const until = when && when !== 'due' ? ` until ${when}` : ''
      return `Paused: today's allowance is used up${until}`
    }
  }
}

/** What each account action is, in ``mutations`` order, for the line that says it failed. */
const FAILED_ACTION = ['sign in', 'join the account', 'cancel', 'sign out', 'confirm the number', 'recover the account'] as const
const FAILED_ACTION_NOUN = ['signing in', 'joining', 'cancelling', 'signing out', 'the number', 'the recovery'] as const

const isForbidden = (error: unknown) => error instanceof ApiValidationError && error.status === 403

/** A window that is not this computer's own: where its account is changed instead. */
export const CHANGE_ON_THAT_COMPUTER = `Change this computer's ${FEATURE_NAME} in Settings → ${DEVICES_PAGE} on that computer. Without the app there, run`

/** "Use as" while signed out: both roles on, folded (tunnel.md §4). */
function RolesFold({ roles, onChange, disabled }: { roles: Roles; onChange: (roles: Roles) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false)
  const words = roles.server && roles.client ? 'server and client' : roles.server ? 'server only' : 'client only'
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2">
        <p>Use as: {words}</p>
        <Button variant="link" size="sm" className="h-auto px-0" aria-expanded={open} aria-controls="remote-roles" onClick={() => setOpen((o) => !o)}>
          {open ? 'Done' : 'Change'}
        </Button>
      </div>
      <Collapsible open={open} id="remote-roles">
        <RolesChoice value={roles} disabled={disabled} onChange={(next) => { if (next.server || next.client) onChange(next) }} />
      </Collapsible>
    </div>
  )
}

/** The account's devices, this computer first; an approver adds, removes, and lets another approve. */
function DevicesSection({ status, onAdd, onSignOut, busy, part = 'all', only }: {
  status: Extract<CloudStatus, { state: 'connected' }>
  onAdd: () => void
  onSignOut: () => void
  busy: boolean
  /** The whole section, or its rows or its note for the page's one list (`DeviceRows`). */
  part?: 'all' | 'rows' | 'note'
  only?: (device: ListedDevice) => boolean
}) {
  const devicesQ = useCloudDevicesQuery(true)
  const remove = useCloudRemoveDevice()
  const promote = useCloudMakeApprover()
  const app = useAppStatusWithNames()
  // Removing and promoting sign the account's device list: only the desktop app can prove the person asked.
  const here = canApproveHere()
  // A remote viewer: these routes answer only this computer.
  if (isForbidden(devicesQ.error)) {
    if (part !== 'all') return null
    return (
      <PanelSection title={FEATURE_NAME} flush>
        <PanelRow label="Signed in" description={relayText(status.relay)} />
      </PanelSection>
    )
  }
  const devices = devicesQ.data
  // An older server keeps no account names: in the desktop app this
  // computer's name is the one remembered for its built-in server.
  const me = isDesktopShell() ? devices?.find((device) => device.me) : undefined
  const ownName = app?.computer_names?.[BUILT_IN_NAME_KEY]
  const names = me && ownName ? { ...app?.computer_names, [me.device_id]: ownName } : app?.computer_names
  const onOwnServer = me !== undefined && computerNameKey(app) === BUILT_IN_NAME_KEY
  const rename = (device: ListedDevice) => {
    if (device.name !== undefined) {
      if (!device.me && !status.signer) return null
      return (name: string) => renameAccountDevice(app, device, name)
    }
    if (device.me) return onOwnServer && serverInUseKeepsName() ? async (name: string) => { await renameComputerInUse(app, name) } : null
    if (device.server && isDesktopShell()) return async (name: string) => { await renameAccountComputer(app ?? null, device.device_id, name) }
    return null
  }
  const renameHint = (device: ListedDevice) => {
    if (rename(device)) return undefined
    return renameHintFor(device, onOwnServer)
  }
  return (
    <>
      <DeviceRows
        devices={devices}
        loading={devicesQ.isLoading}
        noApproverNote={status.recovered === true}
        names={names}
        title={FEATURE_NAME}
        selfLabel="This computer"
        selfLine={relayText(status.relay)}
        selfFacts={[
          { label: 'Status', value: relayText(status.relay) },
          { label: 'Remote sessions', value: String(status.sessions) },
        ]}
        meSigner={status.signer}
        canChange={here}
        changeElsewhere={REMOVE_ELSEWHERE}
        onAdd={status.signer ? onAdd : undefined}
        onRemove={status.signer ? (deviceId) => remove.mutateAsync(deviceId) : undefined}
        removeEffect="It stops reaching your devices through your account."
        onMakeApprover={status.signer ? (deviceId) => promote.mutateAsync(deviceId) : undefined}
        rename={rename}
        renameHint={renameHint}
        uploadName={(deviceId, name) => cloudRenameDevice(deviceId, name)}
        onSignOut={onSignOut}
        signOutDisabled={busy}
        part={part}
        only={only}
      />
      {part !== 'rows' && devicesQ.error && (
        <SettingsLoadError
          message="Couldn't load your devices."
          error={devicesQ.error}
          retrying={devicesQ.isFetching}
          onRetry={() => { void devicesQ.refetch() }}
        />
      )}
      {part !== 'rows' && !devicesQ.error && remove.error && (
        <Callout tone="error" role="alert" title="Couldn't remove the device">
          Check your connection, then try again.
          <ErrorDetails of="removing the device" error={remove.error.message} />
        </Callout>
      )}
    </>
  )
}

/** Requests from devices that signed in, for a computer that approves. */
function PendingSection({ onReview }: { onReview: (row: CloudPending) => void }) {
  const pendingQ = useCloudPendingQuery(true)
  const rows = pendingQ.data ?? []
  if (rows.length === 0) return null
  // Approving signs the account's device list: only the desktop app can prove the person asked.
  const here = canApproveHere()
  const description = here ? 'A device wants to join your account. Only add a device you are adding right now.' : APPROVE_ELSEWHERE
  return (
    <PanelSection title="Wants to join" description={description} flush>
      {rows.map((row) => (
        <PanelRow key={row.enrollment_id} label={pendingLabel(row)} description={rolesAsked(row)}>
          {here && <Button size="sm" variant="primary" onClick={() => onReview(row)}>Review</Button>}
        </PanelRow>
      ))}
    </PanelSection>
  )
}

/** The browser page and its sign-in code, with Open page (and Cancel, when given). */
function BrowserWay({ status, readOnly, cancel = null }: { status: Extract<CloudStatus, { state: 'signing_in' }>; readOnly: boolean; cancel?: ReactNode }) {
  return (
    <>
      <SigningInCopy url={status.url} userCode={status.user_code} fingerprint={status.fingerprint} />
      <div className="flex flex-wrap gap-2">
        {!readOnly && status.url.startsWith('https://') && (
          <a href={status.url} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
            Open page
          </a>
        )}
        {cancel}
      </div>
    </>
  )
}

/** Remote control: the account's part of Settings → Devices. */
/**
 * What the page's one list needs from the account (redesign 5.2): what goes
 * above the list (the state, the note, requests waiting), the rows of the
 * account's other devices that are not computers (its phones), what goes at
 * the foot (Sign out), and Add a device for a computer that may add one.
 */
export interface RemoteControlParts {
  top: ReactNode
  rows: ReactNode
  bottom: ReactNode
  addDevice: (() => void) | null
}

/** Signed in, above the one list. */
export const SIGNED_IN_LINE = 'Signed in to your account. Any device here can open your computers, at home or away.'

/** The phones of the account and its devices that only open others: listed between the computers and the saved servers. */
const notAComputer = (device: ListedDevice) => !device.me && !device.server

export function RemoteControlSection({ around }: {
  /** Settings → Devices: draws the parts around its one list; without it, the section stands alone. */
  around?: (parts: RemoteControlParts) => ReactNode
} = {}) {
  const statusQ = useCloudStatusQuery()
  const login = useCloudLoginMutation()
  const join = useCloudJoinMutation()
  const cancel = useCloudCancelMutation()
  const logout = useCloudLogoutMutation()
  const pickNumber = useCloudPickNumber()
  const confirmRecovery = useCloudConfirmRecovery()
  const recover = useCloudRecover()
  const recoveredAck = useCloudRecoveredAck()
  const promote = useCloudMakeApprover()
  const app = useAppStatusWithNames()

  const status: CloudStatus | undefined = statusQ.data
  // What the page has open, kept per screen (``pairing-ui-state.ts``). It
  // follows the status in render, so a new screen never paints with the
  // last one's folds open.
  const [pairingUi, sendPairing] = useReducer(pairingStep, PAIRING_NONE)
  const [seenStatus, setSeenStatus] = useState<CloudStatus | undefined>(undefined)
  if (status !== seenStatus) {
    setSeenStatus(status)
    if (status) sendPairing({ type: 'status', status })
  }
  const otherWays = otherWaysOpen(pairingUi)
  const withLink = linkOpen(pairingUi)
  const withCode = codeOpen(pairingUi)
  const sheet = sheetOf(pairingUi)
  const askSignOut = () => sendPairing({ type: 'signOut', open: true })
  const connected = status?.state === 'connected'
  // Shared with the devices list (one query): for the sign-out warning.
  const devicesQ = useCloudDevicesQuery(connected)
  const mutations = [login, join, cancel, logout, pickNumber, recover]
  // Not this computer: the status stays visible, the buttons give way to a hint.
  const readOnly = mutations.some((m) => isForbidden(m.error))
  const failedAt = mutations.findIndex((m) => m.error && !isForbidden(m.error))
  const failure = failedAt < 0 ? null : mutations[failedAt].error
  const busy = mutations.some((m) => m.isPending)
  // Both roles on by default; the person may turn one off before signing in.
  const [roles, setRoles] = useState<Roles>(COMPUTER_ROLES)

  /** From a waiting step: stop it, and open the recovery code under Other ways. */
  const useRecoveryCode = () => {
    sendPairing({ type: 'recoveryNext' })
    cancel.mutate()
  }
  const lostPhone = !readOnly && (
    <p>
      <Button variant="link" size="sm" className="h-auto px-0!" disabled={busy} onClick={useRecoveryCode}>
        Lost your phone? Use your recovery code
      </Button>
    </p>
  )
  const cancelButton = (
    <Button size="sm" disabled={busy} onClick={() => cancel.mutate()}>Cancel</Button>
  )
  const signOutButton = (
    <Button size="sm" disabled={busy} onClick={askSignOut}>Sign out</Button>
  )

  let content: ReactNode = null
  switch (status?.state) {
    case 'guest': {
      const notice = status.notice ? noticeCopy(status.notice, status.retry_after) : null
      content = (
        <>
          {notice && (
            <Callout tone={notice.tone ?? 'info'} title={notice.title} role="status">
              {notice.body}
            </Callout>
          )}
          <PanelSection title={FEATURE_NAME} description={GUEST_DESCRIPTION}>
            <Body>
                <p className="text-(--color-text)">Sign in to reach this computer from your other devices, anywhere.</p>
                {!readOnly && (
                  <>
                    <div>
                      <Button variant="primary" size="sm" disabled={busy} onClick={() => login.mutate(roles)}>
                        {status.notice === 'expired' ? 'Sign in again' : 'Sign in'}
                      </Button>
                    </div>
                    <RolesFold roles={roles} onChange={setRoles} disabled={busy} />
                    <div>
                      <Button variant="quiet" size="sm" className="-ml-2.5" aria-expanded={otherWays} aria-controls="remote-other-ways" onClick={() => sendPairing({ type: 'otherWays' })}>
                        <FoldChevron open={otherWays} />
                        Other ways to sign in
                      </Button>
                    </div>
                    <Collapsible open={otherWays} id="remote-other-ways" innerClassName="space-y-4">
                      {withLink ? (
                        <JoinWithLink
                          busy={busy}
                          onJoin={(link) => join.mutate({ link, roles })}
                          hint={`On another computer in your account, open Settings → ${DEVICES_PAGE} → Add a device, choose Can't scan? Use a link, and paste the link here.`}
                        />
                      ) : (
                        <p>
                          Have an invitation link?{' '}
                          <Button variant="link" size="sm" className="h-auto px-0!" disabled={busy} onClick={() => sendPairing({ type: 'withLink' })}>
                            Join with a link
                          </Button>
                        </p>
                      )}
                      {withCode ? (
                        <RecoverWithCode
                          device="computer"
                          busy={busy}
                          onRecover={(code) => recover.mutate({ code, roles })}
                          onCancel={() => sendPairing({ type: 'withCode', open: false })}
                        />
                      ) : (
                        <p>
                          <Button variant="link" size="sm" className="h-auto px-0!" disabled={busy} onClick={() => sendPairing({ type: 'withCode', open: true })}>
                            Lost your phone? Use your recovery code
                          </Button>
                        </p>
                      )}
                    </Collapsible>
                  </>
                )}
            </Body>
          </PanelSection>
        </>
      )
      break
    }
    case 'signing_in':
      content = status.recovering ? (
        <PanelSection title="Recovering your account">
          <Body>
            <p className="text-(--color-text)">Sign in in the browser to finish.</p>
            <BrowserWay status={status} readOnly={readOnly} />
            {!readOnly && <div>{cancelButton}</div>}
          </Body>
        </PanelSection>
      ) : (
        <PanelSection title={FEATURE_NAME} description="Signing in">
          <Body>
            {/* The browser way first: it is all a first device needs. The QR
                code is beside it, for an account that already has a phone. */}
            <div className="flex flex-wrap items-start gap-6">
              <div data-browser-way="" className="min-w-0 flex-1 basis-64 space-y-3">
                <p className="text-(--color-text)">Sign in in your browser</p>
                <BrowserWay status={status} readOnly={readOnly} cancel={readOnly ? null : cancelButton} />
              </div>
              {status.add_link && (
                <div data-scan-way="" className="min-w-0 flex-1 basis-56 space-y-2 border-(--color-border-subtle) sm:border-l sm:pl-6">
                  <ConnectQrCode value={status.add_link} size={120} label="Sign-in QR code" />
                  <ScanCodeCopy minutes={Math.max(1, Math.round(status.expires_in / 60))} />
                </div>
              )}
            </div>
            {lostPhone}
          </Body>
        </PanelSection>
      )
      break
    case 'recovery':
      content = status.code && status.check ? (
        <RecoveryStep
          code={status.code}
          check={status.check}
          busy={busy}
          confirm={confirmRecovery}
          onCancel={() => cancel.mutate()}
        />
      ) : (
        <PanelSection title="Setting up">
          <Body>
            <p>This computer is setting up a new account. Finish on its own screen.</p>
          </Body>
        </PanelSection>
      )
      break
    case 'joining':
      content = (
        <PanelSection title="Joining">
          <Body>
            <p>{JOINING_COPY('this computer')}</p>
            {status.code && (
              <p>
                Matching code:{' '}
                <strong className="font-mono text-(--color-text)">{groupCode(status.code)}</strong>
              </p>
            )}
            {!readOnly && cancelButton}
            {lostPhone}
          </Body>
        </PanelSection>
      )
      break
    case 'invited':
      content = (
        <PanelSection title="Joining">
          <Body>
            <InvitedCopy label={deviceLabel({ kind: status.kind, fingerprint: status.fingerprint })} />
            {!readOnly && cancelButton}
          </Body>
        </PanelSection>
      )
      break
    case 'scanned':
      content = (
        <PanelSection title="Joining">
          <Body>
            <p>{SCANNED_COPY}</p>
            <p>
              Device ID: <strong className="font-mono text-(--color-text)">{status.fingerprint}</strong>
            </p>
            {!readOnly && cancelButton}
          </Body>
        </PanelSection>
      )
      break
    case 'confirming':
      content = (
        <PanelSection title="Joining">
          <Body>
            {status.choices && !readOnly ? (
              <>
                <p className="text-(--color-text)">{PICK_NUMBER}</p>
                <div className="flex gap-2">
                  {status.choices.map((n) => (
                    <Button key={n} size="lg" className="min-w-14 font-mono text-stat tabular-nums" disabled={busy} onClick={() => pickNumber.mutate(n)}>
                      {n}
                    </Button>
                  ))}
                </div>
                <p>
                  No matching number on your phone?{' '}
                  <Button variant="link" size="sm" className="h-auto px-0!" disabled={busy} onClick={() => cancel.mutate()}>Cancel</Button>
                  : this computer joins nothing.
                </p>
              </>
            ) : (
              <p>This computer is joining an account. Finish on its own screen.</p>
            )}
          </Body>
        </PanelSection>
      )
      break
    case 'connected':
      content = readOnly ? (
        <PanelSection title={FEATURE_NAME} flush>
          <PanelRow label="Signed in" description={relayText(status.relay)} />
        </PanelSection>
      ) : (
        <>
          {status.recovered && <RecoveredNote device="computer" busy={recoveredAck.isPending} onDone={() => recoveredAck.mutate()} />}
          <DevicesSection status={status} onAdd={() => sendPairing({ type: 'sheet', sheet: { kind: 'add' } })} onSignOut={askSignOut} busy={busy} />
          {status.signer && <PendingSection onReview={(row: CloudPending) => sendPairing({ type: 'sheet', sheet: { kind: 'review', row } })} />}
        </>
      )
      break
    case 'closing':
      content = (
        <PanelSection title={FEATURE_NAME}>
          <Body>
            <ClosingCopy deletesAt={status.deletes_at} />
            {!readOnly && signOutButton}
          </Body>
        </PanelSection>
      )
      break
    case 'unavailable':
      content = (
        <PanelSection title={FEATURE_NAME}>
          <Body>
            <UnavailableCopy />
          </Body>
        </PanelSection>
      )
      break
    default:
      break
  }

  const oneList = around !== undefined && status?.state === 'connected' && !readOnly
  if (oneList) {
    content = (
      <>
        {status.recovered && <RecoveredNote device="computer" busy={recoveredAck.isPending} onDone={() => recoveredAck.mutate()} />}
        <p className="text-sm text-(--color-text-2)">
          {SIGNED_IN_LINE}
          {/* Only when something is off: online is what the line already says. */}
          {status.relay.state !== 'online' && <span className="block text-(--color-text-muted)">{relayText(status.relay)}</span>}
        </p>
        <DevicesSection status={status} part="note" onAdd={() => {}} onSignOut={askSignOut} busy={busy} />
        {status.signer && <PendingSection onReview={(row: CloudPending) => sendPairing({ type: 'sheet', sheet: { kind: 'review', row } })} />}
      </>
    )
  }
  const parts: RemoteControlParts = {
    top: content,
    rows: oneList ? <DevicesSection status={status} part="rows" only={notAComputer} onAdd={() => {}} onSignOut={askSignOut} busy={busy} /> : null,
    bottom: oneList ? <div>{signOutButton}</div> : null,
    addDevice: oneList && status.signer && canApproveHere() ? () => sendPairing({ type: 'sheet', sheet: { kind: 'add' } }) : null,
  }

  if (statusQ.isLoading) return around ? around({ top: null, rows: null, bottom: null, addDevice: null }) : null
  return (
    <div data-remote-control="" className="space-y-6 md:space-y-8">
      {statusQ.error && (
        <SettingsLoadError
          message={`Couldn't load ${FEATURE_NAME}.`}
          error={statusQ.error}
          retrying={statusQ.isFetching}
          onRetry={() => { void statusQ.refetch() }}
        />
      )}
      {readOnly && (
        <Callout tone="info" role="status">
          {CHANGE_ON_THAT_COMPUTER} <InlineCode>agentd remote login</InlineCode> there.
        </Callout>
      )}
      {failure instanceof Error && (
        <Callout tone="error" role="alert" title={`Couldn't ${FAILED_ACTION[failedAt]}`}>
          Check your connection, then retry.
          <ErrorDetails of={FAILED_ACTION_NOUN[failedAt]} error={failure.message} />
        </Callout>
      )}
      {around ? around(parts) : content}
      {sheet.kind === 'review' && <DesktopApprovalSheet row={sheet.row} onClose={() => sendPairing({ type: 'sheet', sheet: { kind: 'none' } })} />}
      {sheet.kind === 'add' && <DesktopAddDeviceSheet onClose={() => sendPairing({ type: 'sheet', sheet: { kind: 'none' } })} />}
      <SignOutDialog
        open={signOutAsked(pairingUi)}
        onOpenChange={(open) => sendPairing({ type: 'signOut', open })}
        devices={connected ? devicesQ.data : undefined}
        names={app?.computer_names}
        self="computer"
        onMakeApprover={canApproveHere() ? (deviceId) => promote.mutateAsync(deviceId) : undefined}
        onSignOut={() => logout.mutateAsync()}
      />
    </div>
  )
}
