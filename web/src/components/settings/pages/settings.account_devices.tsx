/**
 * Settings → Remote control → Account devices: your account's computers and
 * phones, reached from anywhere.
 *
 * - **One list**: the account's other computers (`useAccountRows`, each
 *   opened with Use), then its phones (`RemoteControlSection`'s rows). Each
 *   row has one status line and Details. At the list's foot, Add a device,
 *   for a computer that may add one.
 * - **The account**: signed in, one sentence above the list and Sign out
 *   at the foot; signed out, its Sign in. The phone's account lives on its
 *   Computers screen, so here it is one row that pushes the same content
 *   (`PhoneAccountContent`) as a page of Settings.
 *
 * This computer, the computers added by address and the local network are
 * on Local servers (`settings.local_servers.tsx`).
 */
import { type ReactNode } from 'react'
import { ChevronRight, MonitorSmartphone } from 'lucide-react'

import { isPhoneCloudShell } from '@/api/phone-cloud'
import { ComputersList } from '@/components/computers/ComputersList'
import { closeSettings, useAccountRows } from '@/components/DesktopAccountRows'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { PhoneAccountContent } from '@/components/settings/pages/settings.remote.phone'
import { ACCOUNT_DEVICES_PAGE, FEATURE_NAME } from '@/components/settings/pages/remote-copy'
import { RemoteControlSection, type RemoteControlParts } from '@/components/settings/pages/settings.remote'
import { ROW_PAD } from '@/components/settings/tokens'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { SectionCard } from '@/components/ui/section-card'
import { isDesktopShell } from '@/lib/desktop-shell'
import { canApproveHere } from '@/lib/approval-proof'
import { cn } from '@/lib/utils'
import { useCloudMakeApprover, useCloudRemoveDevice } from '@/queries/cloud'
import { useDesktopCloudStatus } from '@/queries/cloud-light'
import { usePhoneCloudStatus } from '@/queries/phone-cloud'
import { useHealthQuery } from '@/queries/useHealthQuery'
import { useSettingsStore } from '@/stores/useSettingsStore'

/**
 * The phone: one row to its account, pushed inside Settings (the Computers
 * screen, outside Settings, opens the same content as a sheet).
 */
function PhoneRemoteControlRow() {
  const status = usePhoneCloudStatus().data
  const setSection = useSettingsStore((s) => s.setSection)
  // A build that cannot keep account keys and gives no reason shows no account at all.
  if (status?.state === 'guest' && !status.supported && !status.unsupported) return null
  const line = status?.state === 'connected'
    ? 'Signed in. Your devices, and Add a device'
    : 'Optional: use your computers from this phone, anywhere'
  return (
    <PanelSection title={FEATURE_NAME} flush>
      <PanelRow label="Your account's devices" description={line}>
        <Button size="sm" onClick={() => setSection('account_devices-account')}>
          Open
          <ChevronRight size={14} aria-hidden="true" />
        </Button>
      </PanelRow>
    </PanelSection>
  )
}

/** Settings → Account devices → Remote control on the phone. */
export function PhoneAccountSettingsPage() {
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-4 py-4 pb-safe">
      <PhoneAccountContent />
    </div>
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

export function AccountDevicesSettingsPage() {
  const desktop = isDesktopShell()
  const phone = !desktop && isPhoneCloudShell()
  const accountRows = useAccountRows(desktop || phone, closeSettings, useComputerActions(desktop))
  const health = useHealthQuery()
  const capabilities = health.data?.capabilities
  // The account is this computer's own: shown where the server has it.
  const serverAccount = !phone && (capabilities?.includes('api.cloud') ?? false)
  const page = (parts: RemoteControlParts | null): ReactNode => {
    const listed = accountRows !== null || Boolean(parts?.rows) || Boolean(parts?.addDevice)
    return (
      <>
        {parts?.top}
        {listed && (
          // The page's title names the list: no heading of its own.
          <ComputersList untitled touch={false}>
            {accountRows}
            {parts?.rows}
            {parts?.addDevice && (
              <div className={cn(ROW_PAD, 'flex flex-wrap items-center gap-1')}>
                <Button type="button" variant="quiet" size="sm" onClick={parts.addDevice}>
                  Add a device
                </Button>
              </div>
            )}
          </ComputersList>
        )}
        {phone && <PhoneRemoteControlRow />}
        {parts?.bottom}
      </>
    )
  }
  // Neither the account here nor one this app reaches: say so, not a blank page.
  const nothing = !serverAccount && !phone && accountRows === null
  return (
    <SettingsPage
      title={ACCOUNT_DEVICES_PAGE}
      description="Your account's computers and phones, reached from anywhere."
      loading={nothing && health.isPending}
    >
      {serverAccount ? <RemoteControlSection around={page} /> : nothing ? (
        <SectionCard>
          <EmptyState
            fill={false}
            className="py-6"
            icon={MonitorSmartphone}
            title="No account here"
            body={`The computer this app uses doesn't offer ${FEATURE_NAME}.`}
          />
        </SectionCard>
      ) : page(null)}
    </SettingsPage>
  )
}
