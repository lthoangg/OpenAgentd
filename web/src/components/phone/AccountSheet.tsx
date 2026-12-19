/**
 * The phone's Account as a full-screen sheet, for the Servers screen: it
 * stands before the router (and Settings) exist, so it brings its own frame.
 */
import { OverlayHeader, AppOverlay, OVERLAY_MAX_WIDTH } from '@/components/ui/app-overlay'
import { PhoneAccountContent } from '@/components/settings/pages/settings.remote.phone'
import { FEATURE_NAME } from '@/components/settings/pages/remote-copy'
import { Callout } from '@/components/ui/callout'

export function AccountSheet({ open, onClose, note, onScan }: {
  open: boolean
  onClose: () => void
  /** Why the sheet opened, shown above the account (a computer waiting to be added). */
  note?: string | null
  /** Scan QR code beside Sign in, where the screen has the scanner. */
  onScan?: () => void
}) {
  return (
    <AppOverlay open={open} onClose={onClose} label={FEATURE_NAME} maxWidth={OVERLAY_MAX_WIDTH.narrow} appLevel>
      <OverlayHeader title={FEATURE_NAME} onClose={onClose} />
      <div className="min-h-0 flex-1 space-y-4 overflow-x-hidden overflow-y-auto px-4 py-4 pb-safe">
        {note && <Callout tone="info" role="status">{note}</Callout>}
        <PhoneAccountContent onScan={onScan} />
      </div>
    </AppOverlay>
  )
}
