/**
 * Remote control on Settings → Account devices: this computer's optional account.
 * Guest is the default and is never blocked or nagged.
 *
 * Signed out or on the way in: the setup's three steps (`AccountSetup`):
 * Sign in in the browser, then what the account asks (a new account saves
 * its recovery code; an account with devices approves this computer on one
 * of them), then Done, which offers to add a phone with an invitation code
 * right there. The roles, a recovery code and an invitation link sit under
 * its More options.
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
import { pendingLabel } from '@/api/phone-cloud'
import { DesktopAddDeviceSheet } from '@/components/account/DesktopAddDeviceSheet'
import { DesktopApprovalSheet } from '@/components/account/DesktopApprovalSheet'
import { DeviceRows, type ListedDevice } from '@/components/account/DeviceRows'
import { AccountSetup } from '@/components/account/AccountSetup'
import { RecoveredNote } from '@/components/account/RecoverWithCode'
import { COMPUTER_ROLES, rolesAsked, type Roles } from '@/components/account/RolesChoice'
import { setupStep } from '@/components/account/setup-step'
import { SignOutDialog } from '@/components/account/SignOutDialog'
import { ApiValidationError } from '@/api/client/_shared'
import { ErrorDetails } from '@/components/ui/error-details'
import {
  Body,
  ClosingCopy,
  ACCOUNT_DEVICES_PAGE,
  FEATURE_NAME,
  SETUP_INTRO_COMPUTER,
  UnavailableCopy,
} from '@/components/settings/pages/remote-copy'
import { SettingsLoadError } from '@/components/settings/SettingsPage'
import {
  PAIRING_NONE,
  pairingStep,
  setupDone,
  sheetOf,
  signOutAsked,
} from '@/components/settings/pages/pairing-ui-state'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { InlineCode } from '@/components/ui/inline-code'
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
export const CHANGE_ON_THAT_COMPUTER = `Change this computer's ${FEATURE_NAME} in Settings → ${ACCOUNT_DEVICES_PAGE} on that computer. Without the app there, run`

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

/** Remote control: the account's part of Settings → Account devices. */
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
  /** Settings → Account devices: draws the parts around its one list; without it, the section stands alone. */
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

  const signOutButton = (
    <Button size="sm" disabled={busy} onClick={askSignOut}>Sign out</Button>
  )

  const pending = status && setupStep(status, setupDone(pairingUi))
  const setup = status && pending && (
    <AccountSetup
      status={status}
      step={pending}
      thisOne="this computer"
      intro={{ title: 'Use this computer from anywhere', body: SETUP_INTRO_COMPUTER }}
      busy={busy}
      readOnly={readOnly}
      autoOpen={isDesktopShell()}
      onSignIn={() => login.mutate(roles)}
      onCancel={() => cancel.mutate()}
      onRecover={(code) => recover.mutate({ code, roles })}
      confirmRecovery={confirmRecovery}
      onPickNumber={(n) => pickNumber.mutate(n)}
      onJoin={(link) => join.mutate({ link, roles })}
      roles={{ value: roles, onChange: setRoles }}
      done={{
        onClose: () => sendPairing({ type: 'doneSeen' }),
        // The next job after the first computer: its phone, scanned from here.
        next: status.state === 'connected' && status.signer && canApproveHere()
          ? <DesktopAddDeviceSheet inline={{ title: 'Add your phone' }} onClose={() => sendPairing({ type: 'doneSeen' })} />
          : undefined,
      }}
    />
  )

  let content: ReactNode = null
  switch (status?.state) {
    case 'guest':
    case 'signing_in':
    case 'recovery':
    case 'joining':
    case 'invited':
    case 'scanned':
    case 'confirming':
      content = setup
      break
    case 'connected':
      content = readOnly ? (
        <PanelSection title={FEATURE_NAME} flush>
          <PanelRow label="Signed in" description={relayText(status.relay)} />
        </PanelSection>
      ) : (
        <>
          {setup}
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
        {setup}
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
    // Not beside the Done step's own invitation: one at a time.
    addDevice: oneList && status.signer && canApproveHere() && !setupDone(pairingUi) ? () => sendPairing({ type: 'sheet', sheet: { kind: 'add' } }) : null,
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
