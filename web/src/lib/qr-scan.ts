/**
 * The phone's camera QR scanner (``tauri-plugin-barcode-scanner``), for the
 * `openagentd://connect` code the desktop's Network access card shows.
 * The Servers list fills its own add form from the code.
 */
import { softHapticFeedback } from '@/lib/haptics'
import { isMobileApp } from '@/lib/mobile-app'

/** The iOS and Android apps: the only shells with the scanner plugin. */
export function canScanQr(): boolean {
  return isMobileApp()
}

export type ScanOutcome =
  | { kind: 'scanned'; text: string }
  | { kind: 'denied' }
  | { kind: 'cancelled' }
  /** The scanner could not run (no camera, a missing permission text): its own words. */
  | { kind: 'failed'; error: string }

/** The scanner's Cancel rejects the scan with this (iOS and Android alike). */
const CANCELLED = 'cancelled'

/**
 * Ask for the camera (once), scan one QR code, and return its text.
 *
 * ``windowed``: the camera runs behind the webview instead of over the app,
 * so the app draws the viewfinder (``QrScanOverlay``: one square in an
 * opaque page, with Cancel). While it runs, ``html[data-qr-scanning]``
 * clears the page's background so the camera shows through the square.
 */
export async function scanQrCode(): Promise<ScanOutcome> {
  const scanner = await import('@tauri-apps/plugin-barcode-scanner')
  let permission = await scanner.checkPermissions()
  if (permission !== 'granted') permission = await scanner.requestPermissions()
  if (permission !== 'granted') return { kind: 'denied' }
  const root = document.documentElement
  root.setAttribute('data-qr-scanning', '')
  try {
    const result = await scanner.scan({ windowed: true, formats: [scanner.Format.QRCode] })
    if (!result?.content) return { kind: 'cancelled' }
    // The viewfinder closes by itself: the tap says the code was read.
    softHapticFeedback()
    return { kind: 'scanned', text: result.content }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    return error === CANCELLED ? { kind: 'cancelled' } : { kind: 'failed', error }
  } finally {
    root.removeAttribute('data-qr-scanning')
  }
}

/** Stop a scan in progress (the viewfinder's Cancel); ``scanQrCode`` resolves cancelled. */
export async function cancelQrScan(): Promise<void> {
  const scanner = await import('@tauri-apps/plugin-barcode-scanner')
  await scanner.cancel().catch(() => {})
}
