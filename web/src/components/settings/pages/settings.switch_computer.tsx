/**
 * Settings → Devices — the one home for connecting devices (section id
 * `switch_computer`, its name before).
 *
 * - **Computers**: which computer this app uses. The account's computers
 *   are rows of it (`useAccountRows`), on the desktop and the phone alike,
 *   each opened in this window with Use.
 * - **Remote control**: the account. The desktop app (and a browser on a
 *   server that has it) shows it here (`RemoteControlSection`); the phone's
 *   account lives on its Computers screen, so here it is one row that opens
 *   the same sheet (`AccountSheet`).
 * - **Local network**: in the desktop app, which devices on the home
 *   network may connect, with the access key (`NetworkAccessCard`).
 *
 * The Server dialog shows the same list of computers.
 */
import { useState } from 'react'
import { ChevronRight } from 'lucide-react'

import { isPhoneCloudShell } from '@/api/phone-cloud'
import { AppBackendPanel } from '@/components/AppBackendPanel'
import { DirectSessionsRow } from '@/components/DirectSessionsCard'
import { closeSettings, useAccountRows } from '@/components/DesktopAccountRows'
import { NetworkAccessCard } from '@/components/NetworkAccessCard'
import { AccountSheet } from '@/components/phone/AccountSheet'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { DEVICES_PAGE, FEATURE_NAME } from '@/components/settings/pages/remote-copy'
import { RemoteControlSection } from '@/components/settings/pages/settings.remote'
import { Button } from '@/components/ui/button'
import { PanelRow } from '@/components/ui/panel-row'
import { PanelSection } from '@/components/ui/panel-section'
import { isDesktopShell } from '@/lib/desktop-shell'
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

export function SwitchComputerSettingsPage() {
  const desktop = isDesktopShell()
  const phone = !desktop && isPhoneCloudShell()
  const accountRows = useAccountRows(desktop || phone, closeSettings)
  const capabilities = useHealthQuery().data?.capabilities
  // The account is this computer's own: shown where the server has it.
  const serverAccount = !phone && (capabilities?.includes('api.cloud') ?? false)
  return (
    <SettingsPage
      title={DEVICES_PAGE}
      description="Which computer this app uses, and which devices can reach it."
    >
      <AppBackendPanel active accountRows={accountRows} />
      {phone && <PhoneRemoteControlRow />}
      {serverAccount && <RemoteControlSection />}
      {desktop && <NetworkAccessCard extraRows={<DirectSessionsRow />} />}
    </SettingsPage>
  )
}
