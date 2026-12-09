/**
 * Settings → Remote control → Local servers: the computers this app reaches
 * without the account. This computer first (the OpenAgentd inside the
 * desktop app), then the ones added by address, each with Use and Details,
 * and Add a computer by address (`AppBackendPanel`). In the desktop app,
 * Local network follows: who may connect to this computer on the home
 * network, with the access key (`NetworkAccessCard`), and the account's
 * devices connecting directly (`DirectSessionsRow`).
 *
 * The account's computers and phones are on Account devices.
 */
import { AppBackendPanel } from '@/components/AppBackendPanel'
import { DirectSessionsRow } from '@/components/network-access/DirectSessionsCard'
import { NetworkAccessCard } from '@/components/network-access/NetworkAccessCard'
import { SettingsPage } from '@/components/settings/SettingsPage'
import { LOCAL_SERVERS_PAGE } from '@/components/settings/pages/remote-copy'
import { isDesktopShell } from '@/lib/desktop-shell'

export function LocalServersSettingsPage() {
  const desktop = isDesktopShell()
  return (
    <SettingsPage
      title={LOCAL_SERVERS_PAGE}
      description={desktop
        ? 'This computer and the ones you added by address, and who can reach this one on your network.'
        : 'The computer in use and the ones you added by address.'}
    >
      <AppBackendPanel active untitled />
      {desktop && <NetworkAccessCard extraRows={<DirectSessionsRow />} />}
    </SettingsPage>
  )
}
