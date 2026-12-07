/**
 * Settings → Devices — the one home for connecting devices (section id
 * `switch_computer`, its name before). Redesign 5.2, gallery page 4.
 *
 * - **One list** of everything: this computer first, then the account's
 *   other computers (`useAccountRows`, each opened with Use), then its
 *   phones (`RemoteControlSection`'s rows), then the computers saved by
 *   address. Each row has one status line and Details. Under the list, Add
 *   a device (for a computer that may add one) and Add a computer by address.
 * - **The account** (Remote control): signed in, one sentence above the
 *   list and Sign out at the foot; signed out, its Sign in above the list.
 *   The phone's account lives on its Computers screen, so here it is one
 *   row that opens the same sheet (`AccountSheet`).
 * - **Local network**: in the desktop app, the two switches for who may
 *   connect on the home network, with the access key (`NetworkAccessCard`).
 *
 * The sidebar foot and ⌘K → Switch computer show the same list of computers.
 */
import { useState, type ReactNode } from 'react'
import { ChevronRight, Plus } from 'lucide-react'

import { isPhoneCloudShell } from '@/api/phone-cloud'
import { AppBackendPanel } from '@/components/AppBackendPanel'
import { DirectSessionsRow } from '@/components/DirectSessionsCard'
import { closeSettings, useAccountRows } from '@/components/DesktopAccountRows'
import { NetworkAccessCard } from '@/components/NetworkAccessCard'
import { AccountSheet } from '@/components/phone/AccountSheet'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { DEVICES_PAGE, FEATURE_NAME } from '@/components/settings/pages/remote-copy'
import { RemoteControlSection, type RemoteControlParts } from '@/components/settings/pages/settings.remote'
import { ICON_SIZE_INLINE } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { isDesktopShell } from '@/lib/desktop-shell'
import { canApproveHere } from '@/lib/approval-proof'
import { useCloudMakeApprover, useCloudRemoveDevice } from '@/queries/cloud'
import { useDesktopCloudStatus } from '@/queries/cloud-light'
import { usePhoneCloudStatus } from '@/queries/phone-cloud'
import { useHealthQuery } from '@/queries/useHealthQuery'

/** The phone: one row to the account sheet the Computers screen opens. */
function PhoneRemoteControlRow() {
  const status = usePhoneCloudStatus().data
  const [open, setOpen] = useState(false)
  // A build that cannot keep account keys and gives no reason shows no account at all.
  if (status?.state === 'guest' && !status.supported && !status.unsupported) return null
  const line = status?.state === 'connected'
    ? 'Signed in. Your devices, and Add a device'
    : 'Optional: use your computers from this phone, anywhere'
  return (
    <>
      <PanelSection title={FEATURE_NAME} flush>
        <PanelRow label="Your account's devices" description={line}>
          <Button size="sm" onClick={() => setOpen(true)}>
            Open
            <ChevronRight size={14} aria-hidden="true" />
          </Button>
        </PanelRow>
      </PanelSection>
      <AccountSheet open={open} onClose={() => setOpen(false)} />
    </>
  )
}

/**
 * Remove and Let it add devices in an account computer's Details: for a
 * computer that adds devices, in the app that can prove the person asked.
 */
function useComputerActions(desktop: boolean) {
  const status = useDesktopCloudStatus(desktop).data
  const remove = useCloudRemoveDevice()
  const promote = useCloudMakeApprover()
  if (!desktop || status?.state !== 'connected' || !status.signer || !canApproveHere()) return {}
  return {
    onRemove: (deviceId: string) => remove.mutateAsync(deviceId),
    onMakeApprover: (deviceId: string) => promote.mutateAsync(deviceId),
  }
}

export function SwitchComputerSettingsPage() {
  const desktop = isDesktopShell()
  const phone = !desktop && isPhoneCloudShell()
  const accountRows = useAccountRows(desktop || phone, closeSettings, useComputerActions(desktop))
  const capabilities = useHealthQuery().data?.capabilities
  // The account is this computer's own: shown where the server has it.
  const serverAccount = !phone && (capabilities?.includes('api.cloud') ?? false)
  const page = (parts: RemoteControlParts | null): ReactNode => (
    <>
      {parts?.top}
      <AppBackendPanel
        active
        untitled
        accountRows={<>{accountRows}{parts?.rows}</>}
        footerActions={parts?.addDevice ? (
          <Button type="button" variant="quiet" size="sm" onClick={parts.addDevice}>
            <Plus size={ICON_SIZE_INLINE} aria-hidden="true" />
            Add a device
          </Button>
        ) : null}
      />
      {phone && <PhoneRemoteControlRow />}
      {desktop && <NetworkAccessCard extraRows={<DirectSessionsRow />} />}
      {parts?.bottom}
    </>
  )
  return (
    <SettingsPage
      title={DEVICES_PAGE}
      description="Your computers and phones, and who can reach this computer."
    >
      {serverAccount ? <RemoteControlSection around={page} /> : page(null)}
    </SettingsPage>
  )
}
