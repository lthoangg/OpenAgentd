import type { UpdateStatus } from '@/lib/updater'
import { defineMachine } from '@/utils/machine'

/** What a button of Settings → About's Updates did, so a failure says what failed. */
export type UpdateAction = 'check' | 'download' | 'install'

/**
 * Settings → About's Updates (``UpdatesSection``): one action at a time
 * (check, download, install), and the updater's last word.
 *
 * ``busy`` while an action runs; ``status`` is what the row shows meanwhile
 * (Checking…, the download as it goes, Installing…). A desktop install
 * never settles here: the app restarts. Android hands the APK to the system
 * installer and comes back to ``downloaded``.
 */
export type AboutUpdate =
  | { kind: 'idle'; action: UpdateAction; status: UpdateStatus | null }
  | { kind: 'busy'; action: UpdateAction; status: UpdateStatus | null }

export type AboutUpdateEvent =
  | { type: 'check' }
  | { type: 'download' }
  | { type: 'install' }
  /** A step of the running action, shown as it happens (a found update downloading). */
  | { type: 'progress'; status: UpdateStatus }
  | { type: 'settled'; status: UpdateStatus }
  /** Android: the system installer took the APK. */
  | { type: 'handed_off' }
  /** Desktop: where the shell's own update already is, as the page opens. */
  | { type: 'known'; status: UpdateStatus }
  | { type: 'failed'; message: string }

export const UPDATE_IDLE: AboutUpdate = { kind: 'idle', action: 'check', status: null }

const done = (s: AboutUpdate, status: UpdateStatus | null): AboutUpdate => ({ kind: 'idle', action: s.action, status })

export const aboutUpdateMachine = defineMachine<AboutUpdate, AboutUpdateEvent>('about update', {
  idle: {
    known: (s, e) => (s.status ? s : { ...s, status: e.status }),
    check: () => ({ kind: 'busy', action: 'check', status: { status: 'checking' } }),
    download: (s) => ({ kind: 'busy', action: 'download', status: s.status }),
    install: (s) => ({ kind: 'busy', action: 'install', status: s.status ? { ...s.status, status: 'installing' } : { status: 'installing' } }),
  },
  busy: {
    // A press came first: its action has the last word.
    known: (s) => s,
    progress: (s, e) => ({ ...s, status: e.status }),
    settled: (s, e) => done(s, e.status),
    handed_off: (s) => done(s, s.status ? { ...s.status, status: 'downloaded' } : null),
    failed: (s, e) => done(s, { status: 'error', message: e.message }),
  },
})
