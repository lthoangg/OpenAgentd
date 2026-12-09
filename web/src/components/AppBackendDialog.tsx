/**
 * AppBackendDialog — the list of computers in an overlay, for places that
 * need it outside Settings: the sidebar foot and ⌘K → Switch computer, the
 * loading screen (no server yet), the footer health dot, and a scanned
 * `openagentd://connect` link. Settings → Local servers renders the same
 * `AppBackendPanel` as a page, with the same account computers in the
 * desktop app, and holds the rest (the account's phones, the network
 * switches): Local servers… at the foot opens it.
 *
 * As tall as its list (`fit`). A plain header: "Computers", one line on
 * what the list is for, and × as a keycap button. The groups follow
 * (Connected to, Local servers, Account devices: signed out, one row leads
 * to Sign in), then a footer with Add by address and Local servers….
 */
import { useRef } from 'react'
import { Plus } from 'lucide-react'
import { AppOverlay, OVERLAY_MAX_WIDTH, OverlayHeader } from '@/components/ui/app-overlay'
import { OVERLAY_BODY } from '@/components/ui/panel-tokens'
import { AppBackendPanel, type AppBackendPanelControl, type AppBackendPrefill } from '@/components/AppBackendPanel'
import { COMPUTERS_LINE, ComputerGroup } from '@/components/computers/ComputersList'
import { AccountSignInRow, useAccountRowParts, useAccountSignedOut, type AccountRowParts } from '@/components/DesktopAccountRows'
import { Button } from '@/components/ui/button'
import { isDesktopShell } from '@/lib/desktop-shell'
import { useSettingsStore } from '@/stores/useSettingsStore'

export type { AppBackendPrefill }

/** The line under the dialog's title. */

interface AppBackendDialogProps {
  /** Whether the connection dialog is visible. */
  open: boolean
  /** Called when the dialog should open or close. */
  onOpenChange: (open: boolean) => void
  /** Fill the form and test it; the user still confirms with Save and use. */
  prefill?: AppBackendPrefill | null
}

export function AppBackendDialog({ open, onOpenChange, prefill = null }: AppBackendDialogProps) {
  const desktop = isDesktopShell()
  const close = () => onOpenChange(false)
  const openSettings = (page: 'local_servers' | 'account_devices') => {
    close()
    useSettingsStore.getState().openSettings(page)
  }
  // The account's computers, asked for only while the dialog shows.
  const parts = useAccountRowParts(open && desktop, close)
  const signedOut = useAccountSignedOut(open && desktop)
  const signIn: AccountRowParts | null = signedOut
    ? (only) => only === 'others' ? (
      <ComputerGroup id="account" title="Account devices">
        <AccountSignInRow onOpen={() => openSettings('account_devices')} />
      </ComputerGroup>
    ) : null
    : null
  const panel = useRef<AppBackendPanelControl>(null)
  // Always mounted: AppOverlay owns the enter and exit, so closing fades out
  // like every other overlay instead of snapping shut.
  return (
    <AppOverlay open={open} onClose={close} label="Computers" maxWidth={OVERLAY_MAX_WIDTH.narrow} fit>
      <OverlayHeader plain title="Computers" subtitle={COMPUTERS_LINE} onClose={close} />

      <div className={`${OVERLAY_BODY} pt-3 md:pt-4`}>
        <AppBackendPanel active={open} prefill={prefill} untitled accountRows={parts ?? signIn} addPlacement="host" controlRef={panel} />
      </div>
      <footer data-computers-footer="" className="flex shrink-0 items-center gap-2 border-t border-(--color-border-subtle) px-4 py-2.5 md:px-6">
        <Button type="button" variant="secondary" size="sm" onClick={(event) => panel.current?.openAdd(event.currentTarget)}>
          <Plus size={12} aria-hidden="true" />
          Add by address
        </Button>
        <Button type="button" variant="quiet" size="sm" className="ml-auto" onClick={() => openSettings('local_servers')}>
          Local servers…
        </Button>
      </footer>
    </AppOverlay>
  )
}
