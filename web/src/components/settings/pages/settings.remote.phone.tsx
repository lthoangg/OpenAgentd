/**
 * Remote control on the phone. The account belongs to the phone
 * itself and is driven by the app shell's commands (`api/phone-cloud.ts`),
 * not by a server's `/api/cloud`. Signed out or on the way in, the setup's
 * three steps (`AccountSetup`): Sign in in the browser, then what the
 * account asks (save the recovery code, or approve this phone on a device
 * already in it), with **Scan QR code** first and primary, for a computer
 * that shows its Add a device code, and Sign in beside it for the first
 * computer. Nothing here blocks or nags. It is shown in
 * one place, the sheet the Computers screen opens (`AccountSheet`), which
 * Settings → Account devices opens too, and on a new device's first screen.
 *
 * Signed in: one list of the account's devices (`DeviceRows`), this phone
 * first with Sign out; key and role are under each device's Details. The
 * only device that can add devices is asked to let another one first
 * (`SignOutDialog`).
 */
import { useState, type ReactNode } from 'react'

import { isServer, pendingLabel, phoneCloudOpenSignIn, phoneCloudRenameDevice, type PendingRow } from '@/api/phone-cloud'
import { DeviceRows, type ListedDevice } from '@/components/account/DeviceRows'
import { RecoveredNote } from '@/components/account/RecoverWithCode'
import { SignOutDialog } from '@/components/account/SignOutDialog'
import { ApprovalSheet } from '@/components/phone/ApprovalSheet'
import {
  Body,
  ClosingCopy,
  FEATURE_NAME,
  SETUP_INTRO_PHONE,
  SCAN_INTRO_PHONE,
  UnavailableCopy,
  welcomeTitle,
} from '@/components/settings/pages/remote-copy'
import { AccountSetup } from '@/components/account/AccountSetup'
import { setupStep } from '@/components/account/setup-step'
import { thisDeviceName } from '@/lib/device-words'
import { Button } from '@/components/ui/button'
import { Callout } from '@/components/ui/callout'
import { SettingsLoadError } from '@/components/settings/SettingsPage'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { useAppStatusWithNames } from '@/lib/account-computers'
import { renameAccountComputer, renameAccountDevice, renameHintFor } from '@/lib/computer-rename'
import {
  usePhoneCancel,
  usePhoneCloudDevices,
  usePhoneCloudPending,
  usePhoneCloudStatus,
  usePhoneConfirmRecovery,
  usePhoneMakeApprover,
  usePhonePickNumber,
  usePhoneRecover,
  usePhoneRecoveredAck,
  usePhoneRemoveDevice,
  usePhoneSignIn,
  usePhoneSignOut,
} from '@/queries/phone-cloud'
import { useTaskCardStore } from '@/stores/useTaskCardStore'

/** The account's devices, this phone first; an approver adds, removes, and lets another approve. */
function DevicesSection({ signer, recovered = false, onAdd, onSignOut, busy }: { signer: boolean; recovered?: boolean; onAdd: () => void; onSignOut: () => void; busy: boolean }) {
  const devicesQ = usePhoneCloudDevices(true)
  const remove = usePhoneRemoveDevice()
  const promote = usePhoneMakeApprover()
  const app = useAppStatusWithNames()
  // An older shell does not say what a device is used as: read it by kind.
  const devices = devicesQ.data?.map((device) => ({ ...device, server: isServer(device), client: device.client ?? !isServer(device) }))
  const rename = (device: ListedDevice) => {
    if (device.name !== undefined) {
      if (!device.me && !signer) return null
      return (name: string) => renameAccountDevice(app, device, name)
    }
    // An older shell: computers only, on the computer itself.
    return device.server && !device.me ? async (name: string) => { await renameAccountComputer(app ?? null, device.device_id, name) } : null
  }
  return (
    <>
      <DeviceRows
        devices={devices}
        loading={devicesQ.isLoading}
        noApproverNote={recovered}
        names={app?.computer_names}
        selfLabel="This phone"
        meSigner={signer}
        canChange
        onAdd={signer ? onAdd : undefined}
        onRemove={signer ? (deviceId) => remove.mutateAsync(deviceId) : undefined}
        removeEffect="It stops reaching your computers through your account."
        onMakeApprover={signer ? (deviceId) => promote.mutateAsync(deviceId) : undefined}
        rename={rename}
        renameHint={(device) => (rename(device) ? undefined : renameHintFor(device))}
        uploadName={(deviceId, name) => phoneCloudRenameDevice(deviceId, name)}
        onSignOut={onSignOut}
        signOutDisabled={busy}
      />
      {devicesQ.error && (
        <SettingsLoadError
          message="Couldn't load your devices."
          error={devicesQ.error}
          retrying={devicesQ.isFetching}
          onRetry={() => { void devicesQ.refetch() }}
        />
      )}
      {!devicesQ.error && remove.error && <Callout tone="error" role="alert">{remove.error.message}</Callout>}
    </>
  )
}

/** Requests from new devices, for a phone that approves. */
function PendingSection({ onReview }: { onReview: (row: PendingRow) => void }) {
  const pendingQ = usePhoneCloudPending(true, true)
  const rows = pendingQ.data ?? []
  if (rows.length === 0) return null
  return (
    <PanelSection title="Wants to join" description="Only add a device you are adding right now." flush>
      {rows.map((row) => (
        <PanelRow key={row.enrollment_id} label={pendingLabel(row)}>
          <Button variant="primary" onClick={() => onReview(row)}>Review</Button>
        </PanelRow>
      ))}
    </PanelSection>
  )
}

export function PhoneAccountContent({ onScan, large = false }: {
  /** Scan QR code first and primary: where the screen has the scanner (Computers, the first screen). Without it, Sign in leads. */
  onScan?: () => void
  /** The first screen: the Sign in and Scan buttons stretch to the width. */
  large?: boolean
} = {}) {
  const statusQ = usePhoneCloudStatus()
  const status = statusQ.data
  const signIn = usePhoneSignIn()
  const cancel = usePhoneCancel()
  const signOut = usePhoneSignOut()
  const confirmRecovery = usePhoneConfirmRecovery()
  const recover = usePhoneRecover()
  const pick = usePhonePickNumber()
  const recoveredAck = usePhoneRecoveredAck()
  const devicesQ = usePhoneCloudDevices(status?.state === 'connected')
  const promote = usePhoneMakeApprover()
  const app = useAppStatusWithNames()
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)
  const [reviewing, setReviewing] = useState<PendingRow | null>(null)

  const busy = signIn.isPending || cancel.isPending || signOut.isPending || recover.isPending || pick.isPending
  const failure = signIn.error ?? cancel.error ?? signOut.error ?? recover.error ?? pick.error ?? statusQ.error

  const signOutButton = <Button disabled={busy} onClick={() => setConfirmingSignOut(true)}>Sign out</Button>
  const self = thisDeviceName()
  const thisOne = self === 'phone' ? 'this phone' : `this ${self}`

  let content: ReactNode = null
  const step = status ? setupStep(status) : null
  // A phone that cannot hold an account says why (Android: too old, or no
  // secure key store); with no reason, no account UI at all.
  if (status?.state === 'guest' && !status.supported) {
    if (status.unsupported) {
      content = (
        <PanelSection title={FEATURE_NAME}>
          <Body><p>{status.unsupported}</p></Body>
        </PanelSection>
      )
    }
  } else if (status && step) {
    content = (
      <AccountSetup
        status={status}
        step={step}
        thisOne={thisOne}
        // The first screen's large title already says it.
        intro={{ title: large ? null : welcomeTitle(self), body: onScan ? SCAN_INTRO_PHONE : SETUP_INTRO_PHONE }}
        busy={busy}
        autoOpen
        openWindow={phoneCloudOpenSignIn}
        large={large}
        onSignIn={() => signIn.mutate()}
        onCancel={() => cancel.mutate()}
        onRecover={(code) => recover.mutate(code)}
        confirmRecovery={confirmRecovery}
        onPickNumber={(n) => pick.mutate(n)}
        onScan={onScan}
      />
    )
  }
  switch (status?.state) {
    case 'connected':
      content = (
        <>
          {status.recovered && <RecoveredNote device="phone" busy={recoveredAck.isPending} onDone={() => recoveredAck.mutate()} />}
          <DevicesSection signer={status.signer} recovered={status.recovered === true} onAdd={() => useTaskCardStore.getState().startInvite('phone')} onSignOut={() => setConfirmingSignOut(true)} busy={busy} />
          {status.signer && <PendingSection onReview={setReviewing} />}
        </>
      )
      break
    case 'closing':
      content = (
        <PanelSection title="Status">
          <Body>
            <ClosingCopy deletesAt={status.deletes_at} />
            {signOutButton}
          </Body>
        </PanelSection>
      )
      break
    case 'unavailable':
      content = (
        <PanelSection title="Status">
          <Body>
            <UnavailableCopy />
            {signOutButton}
          </Body>
        </PanelSection>
      )
      break
    default:
      break
  }

  return (
    <div className="space-y-6 md:space-y-8">
      {failure && <Callout tone="error" role="alert" title="That didn't work">{failure.message}</Callout>}
      {content}
      {reviewing && <ApprovalSheet row={reviewing} onClose={() => setReviewing(null)} />}
      <SignOutDialog
        open={confirmingSignOut}
        onOpenChange={setConfirmingSignOut}
        devices={status?.state === 'connected' ? devicesQ.data?.map((device) => ({ ...device, server: isServer(device), client: device.client ?? !isServer(device) })) : undefined}
        names={app?.computer_names}
        self={self === 'phone' ? 'phone' : self}
        onMakeApprover={(deviceId) => promote.mutateAsync(deviceId)}
        onSignOut={() => signOut.mutateAsync()}
      />
    </div>
  )
}
