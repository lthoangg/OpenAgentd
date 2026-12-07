import { defineMachine } from '@/utils/machine'

/**
 * The Computers screen's QR scanner (``useScanAnyCode``): the camera is up
 * (``scanning``), or the last scan said why it went nowhere (``failed``,
 * with the shell's own words for a failed join in ``detail``).
 *
 * A join is claimed after the camera closes, so its failure comes back
 * while the scanner is ``idle``.
 */
export type QrScan = { kind: 'idle' } | { kind: 'scanning' } | { kind: 'failed'; error: string; detail: string | null }

export type QrScanEvent =
  | { type: 'scan' }
  /** The camera closed: a code, a cancel, or nothing. */
  | { type: 'closed' }
  | { type: 'failed'; error: string; detail?: string }
  | { type: 'clear' }

export const SCAN_IDLE: QrScan = { kind: 'idle' }

const failed = (_s: QrScan, e: Extract<QrScanEvent, { type: 'failed' }>): QrScan => ({ kind: 'failed', error: e.error, detail: e.detail ?? null })

export const qrScanMachine = defineMachine<QrScan, QrScanEvent>('qr scan', {
  idle: { scan: () => ({ kind: 'scanning' }), failed, clear: (s) => s },
  // A new scan starts clean.
  failed: { scan: () => ({ kind: 'scanning' }), failed, clear: () => SCAN_IDLE },
  scanning: {
    closed: () => SCAN_IDLE,
    // The camera itself refused (access off).
    failed,
  },
})
