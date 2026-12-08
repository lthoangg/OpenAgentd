/**
 * AppBackendDialog — the list of computers in an overlay, for places that
 * need it outside Settings: the sidebar foot and ⌘K → Switch computer, the
 * loading screen (no server yet), the footer health dot, and a scanned
 * `openagentd://connect` link. Settings → Local servers renders the same
 * `AppBackendPanel` as a page, with the same account computers in the
 * desktop app, and holds the rest (the account's phones, the network
 * switches): Local servers… at the foot opens it. One close button, in the header.
 */
import { AppOverlay, OVERLAY_MAX_WIDTH, OverlayHeader } from '@/components/ui/app-overlay'
import { OVERLAY_BODY } from '@/components/ui/panel-tokens'
import { AppBackendPanel, type AppBackendPrefill } from '@/components/AppBackendPanel'
import { useAccountRows } from '@/components/DesktopAccountRows'
import { Button } from '@/components/ui/button'
import { isDesktopShell } from '@/lib/desktop-shell'
import { useSettingsStore } from '@/stores/useSettingsStore'

export type { AppBackendPrefill }

interface AppBackendDialogProps {
  /** Whether the connection dialog is visible. */
  open: boolean
  /** Called when the dialog should open or close. */
  onOpenChange: (open: boolean) => void
  /** Fill the form and test it; the user still confirms with Save and use. */
  prefill?: AppBackendPrefill | null
}

export function AppBackendDialog({ open, onOpenChange, prefill = null }: AppBackendDialogProps) {
  // The account's computers, asked for only while the dialog shows.
  const accountRows = useAccountRows(open && isDesktopShell(), () => onOpenChange(false))
  // Always mounted: AppOverlay owns the enter and exit, so closing fades out
  // like every other overlay instead of snapping shut.
  return (
    <AppOverlay open={open} onClose={() => onOpenChange(false)} label="Computers" maxWidth={OVERLAY_MAX_WIDTH.narrow}>
      <OverlayHeader title="Computers" onClose={() => onOpenChange(false)} />

      <div className={OVERLAY_BODY}>
        <AppBackendPanel active={open} prefill={prefill} untitled accountRows={accountRows} />
        <div className="mt-3 flex justify-end">
          <Button
            type="button"
            variant="quiet"
            size="sm"
            onClick={() => {
              onOpenChange(false)
              useSettingsStore.getState().openSettings('local_servers')
            }}
          >
            Local servers…
          </Button>
        </div>
      </div>
    </AppOverlay>
  )
}
