/**
 * The access key as the Local network card (``NetworkAccessCard``) holds it
 * (``web/src/AGENTS.md`` → State machines). The key is read from the
 * credential store only on request (Show, Copy, Show QR), and is shown or
 * put in a QR only once read.
 *
 * - ``unknown``: not read, or forgotten because it changed (a new key, or
 *   access turned on or off).
 * - ``reading``: read ``seq`` is out. A second request waits on the same read.
 * - ``known``: the key, whether it shows, and the QR link built from it.
 *
 * A read that answers after the key was forgotten is dropped, so the card
 * never shows, copies or encodes a key that was just replaced.
 */
import { defineMachine } from '@/utils/machine'

export type AccessKey =
  | { kind: 'unknown' }
  | { kind: 'reading'; seq: number }
  | { kind: 'known'; key: string; revealed: boolean; qrLink: string | null }

export type AccessKeyEvent =
  | { type: 'read'; seq: number }
  | { type: 'readDone'; seq: number; key: string }
  | { type: 'readFailed'; seq: number }
  /** The key changed or access turned on or off: read it afresh next time. */
  | { type: 'forget' }
  | { type: 'reveal' }
  | { type: 'hide' }
  | { type: 'showQr'; link: string }
  | { type: 'hideQr' }

export const KEY_UNKNOWN: AccessKey = { kind: 'unknown' }

const forget = (): AccessKey => KEY_UNKNOWN

export const accessKeyMachine = defineMachine<AccessKey, AccessKeyEvent>('access key', {
  unknown: {
    read: (_, e) => ({ kind: 'reading', seq: e.seq }),
    // A read from before the key was forgotten.
    readDone: (s) => s,
    readFailed: (s) => s,
    forget,
  },
  reading: {
    // Show, then Copy, before the first read answers: one read serves both.
    read: (s) => s,
    readDone: (s, e) => (e.seq === s.seq ? { kind: 'known', key: e.key, revealed: false, qrLink: null } : s),
    readFailed: (s, e) => (e.seq === s.seq ? KEY_UNKNOWN : s),
    forget,
  },
  known: {
    // Already read: nothing goes out.
    read: (s) => s,
    readDone: (s) => s,
    readFailed: (s) => s,
    forget,
    reveal: (s) => ({ ...s, revealed: true }),
    hide: (s) => ({ ...s, revealed: false }),
    showQr: (s, e) => ({ ...s, qrLink: e.link }),
    hideQr: (s) => ({ ...s, qrLink: null }),
  },
})

/** The key, once read. */
export const knownKey = (s: AccessKey): string | null => (s.kind === 'known' ? s.key : null)

/** The key shows in place of the dots. */
export const shownKey = (s: AccessKey): string | null => (s.kind === 'known' && s.revealed ? s.key : null)

/** The connect link the QR encodes, while it shows. */
export const shownQrLink = (s: AccessKey): string | null => (s.kind === 'known' ? s.qrLink : null)
