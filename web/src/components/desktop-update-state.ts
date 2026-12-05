import type { UpdateStatus } from '@/lib/updater'
import { defineMachine } from '@/utils/machine'

/**
 * One update, from the shell announcing it to the app restarting
 * (``UpdateCard``).
 *
 * - ``idle``: nothing to show.
 * - ``available``: Android asks before it downloads an APK.
 * - ``downloading``: a download runs. ``own`` is true when this window
 *   started it, so its end (``downloaded`` or ``downloadFailed``) is this
 *   state's to take. ``retry`` is where a failed download returns to (the
 *   ask Android's Download left).
 * - ``ready``: downloaded; restart, or wait for the agents (``waiting``).
 *   ``fetching`` is the version this window started downloading while this
 *   one was on screen (the desktop fetches a newer one on its own).
 * - ``installing``: the restart or the installer was asked for. It takes no
 *   announcement until it ends.
 * - ``dismissed``: Later. Nothing takes the card back, whatever a download
 *   in flight, a status from the shell or a check says, until the next
 *   check (``recheck``): a download that ends after Later must not show
 *   "ready" again.
 *
 * The download itself, the restart's timeout and the toasts are effects the
 * component runs around these moves.
 */
export type DesktopUpdate =
  | { kind: 'idle' }
  | { kind: 'available'; status: UpdateStatus }
  | { kind: 'downloading'; status: UpdateStatus; own: boolean; retry: UpdateStatus | null }
  | { kind: 'ready'; status: UpdateStatus; waiting: boolean; fetching: string | null }
  | { kind: 'installing'; status: UpdateStatus }
  | { kind: 'dismissed' }

export type DesktopUpdateEvent =
  /** The shell announces an update the app asks about (Android). */
  | { type: 'offer'; status: UpdateStatus }
  /** The shell announces an update the desktop downloads by itself. */
  | { type: 'fetch'; status: UpdateStatus }
  /** The shell reports a download's progress. */
  | { type: 'progress'; status: UpdateStatus }
  /** The shell reports the installer or the restart has started. */
  | { type: 'installing'; status: UpdateStatus }
  /** An update is downloaded: the shell says so, or this window's download ended. */
  | { type: 'downloaded'; status: UpdateStatus }
  /** This window's download failed. */
  | { type: 'downloadFailed' }
  /** Nothing to install: up to date, a failed check, idle, checking. */
  | { type: 'cleared' }
  /** Download was pressed (Android). */
  | { type: 'download' }
  | { type: 'later' }
  /** A check ran: the next announcement is welcome again. */
  | { type: 'recheck' }
  /** Restart when the agents finish. */
  | { type: 'wait' }
  | { type: 'cancelWait' }
  | { type: 'install' }
  /** The installer or the restart ended without replacing the app. */
  | { type: 'installEnded'; to: 'ready' | 'idle' }

export const NO_UPDATE: DesktopUpdate = { kind: 'idle' }

const versionOf = (status: UpdateStatus): string => status.version ?? ''
const keep = (s: DesktopUpdate): DesktopUpdate => s
const idle = (): DesktopUpdate => NO_UPDATE
const offer = (_: DesktopUpdate, e: { status: UpdateStatus }): DesktopUpdate => ({ kind: 'available', status: e.status })
const fetchNew = (_: DesktopUpdate, e: { status: UpdateStatus }): DesktopUpdate => ({ kind: 'downloading', status: e.status, own: true, retry: null })
const progress = (_: DesktopUpdate, e: { status: UpdateStatus }): DesktopUpdate => ({ kind: 'downloading', status: e.status, own: false, retry: null })
const installing = (_: DesktopUpdate, e: { status: UpdateStatus }): DesktopUpdate => ({ kind: 'installing', status: e.status })
const ready = (_: DesktopUpdate, e: { status: UpdateStatus }): DesktopUpdate => ({ kind: 'ready', status: e.status, waiting: false, fetching: null })
const dismiss = (): DesktopUpdate => ({ kind: 'dismissed' })

export const desktopUpdateMachine = defineMachine<DesktopUpdate, DesktopUpdateEvent>('desktop update', {
  idle: {
    offer,
    fetch: fetchNew,
    progress,
    installing,
    downloaded: ready,
    // A download that ended after the card was cleared: nothing to take it back.
    downloadFailed: keep,
    cleared: keep,
  },
  available: {
    offer,
    fetch: fetchNew,
    progress,
    installing,
    downloaded: ready,
    downloadFailed: keep,
    cleared: idle,
    download: (s) => ({ kind: 'downloading', status: s.status, own: true, retry: s.status }),
    later: dismiss,
  },
  downloading: {
    // This window's download decides its own end: an announcement or a
    // cleared check is not it. A download the shell runs follows the shell.
    offer: (s, e) => (s.own ? s : offer(s, e)),
    fetch: (s, e) => (s.own ? s : fetchNew(s, e)),
    progress: (s, e) => ({ ...s, status: e.status }),
    installing,
    downloaded: ready,
    downloadFailed: (s) => (s.own && s.retry ? { kind: 'available', status: s.retry } : s.own ? NO_UPDATE : s),
    cleared: (s) => (s.own ? s : NO_UPDATE),
    later: dismiss,
  },
  ready: {
    offer,
    // The desktop fetches a newer version while this one is on screen; the
    // same version again, or one already being fetched, is not fetched twice.
    fetch: (s, e) => (s.fetching !== null || versionOf(e.status) === versionOf(s.status) ? s : { ...s, fetching: versionOf(e.status) }),
    progress,
    installing,
    downloaded: (s, e) => ({ kind: 'ready', status: e.status, waiting: s.waiting, fetching: null }),
    downloadFailed: (s) => (s.fetching === null ? s : { ...s, fetching: null }),
    cleared: idle,
    later: dismiss,
    wait: (s) => ({ ...s, waiting: true }),
    cancelWait: (s) => ({ ...s, waiting: false }),
    install: (s) => ({ kind: 'installing', status: s.status }),
  },
  installing: {
    // The restart or the installer owns the card until it ends.
    offer: keep,
    fetch: keep,
    progress: keep,
    installing: keep,
    downloaded: keep,
    downloadFailed: keep,
    cleared: keep,
    installEnded: (s, e) => (e.to === 'ready' ? { kind: 'ready', status: { ...s.status, status: 'downloaded' }, waiting: false, fetching: null } : NO_UPDATE),
  },
  dismissed: {
    // Later holds until the next check, however the download or the shell moves.
    offer: keep,
    fetch: keep,
    progress: keep,
    installing: keep,
    downloaded: keep,
    downloadFailed: keep,
    cleared: keep,
    recheck: idle,
  },
})

/** The status the card draws from; idle when there is none. */
export function updateStatus(s: DesktopUpdate): UpdateStatus {
  return 'status' in s ? s.status : { status: 'idle' }
}

/** The version this window is downloading by itself, if any. */
export function fetchingVersion(s: DesktopUpdate): string | null {
  if (s.kind === 'downloading' && s.own) return versionOf(s.status)
  if (s.kind === 'ready') return s.fetching
  return null
}

/** The move began a download this window must run. */
export const startsFetch = (from: DesktopUpdate, to: DesktopUpdate): boolean => fetchingVersion(from) === null && fetchingVersion(to) !== null

/** Restart when the agents finish was chosen, and the update is ready. */
export const waitsForAgents = (s: DesktopUpdate): boolean => s.kind === 'ready' && s.waiting

/** Which line the state puts on screen, if any. The desktop shows its download to nobody. */
export function updateLine(s: DesktopUpdate, mobile: boolean): 'available' | 'downloading' | 'ready' | 'installing' | null {
  if (s.kind === 'ready') return 'ready'
  if (s.kind === 'installing') return 'installing'
  if (!mobile) return null
  if (s.kind === 'available' || s.kind === 'downloading') return s.kind
  return null
}
