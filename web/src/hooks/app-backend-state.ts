/**
 * The backend this window starts on, from launch until the app runs and
 * after (``useAppBackendBootstrap``; ``web/src/AGENTS.md`` → State machines).
 * ``App`` shows the app once ``ready``, and its loading or recovery screen
 * before that.
 *
 * - ``probing``: asking the shell for its server, polling until it answers
 *   ready (a browser is ready at once).
 * - ``starting``: the shell answered ready and its server is being applied
 *   (auth, the stored key). One start at a time: the poll and a switch both
 *   ask ``can(start)``. The poll's deadline still holds, so a start that
 *   never finishes reaches the recovery screen.
 * - ``ready``: the API base URL and auth are set; the app runs.
 * - ``unavailable``: no server came up. ``failed`` when the shell said its
 *   own start-up failed (its ``message`` is for Copy details), else it only
 *   took too long.
 * - ``retrying``: Retry asked the shell to start the bundled server again;
 *   the recovery screen stays, its button spinning, until probing starts over.
 */
import { defineMachine } from '@/utils/machine'

export type AppBackend =
  | { kind: 'probing' }
  | { kind: 'starting'; from: 'probing' | 'unavailable' }
  | { kind: 'ready' }
  | { kind: 'unavailable'; failed: boolean; message: string | null }
  | { kind: 'retrying'; failed: boolean; message: string | null }

export type AppBackendEvent =
  /** Apply the server the shell answered with. */
  | { type: 'start' }
  /** Applying it failed: back to where it started from, and the poll goes on. */
  | { type: 'startFailed' }
  /** The base URL and auth are applied (a poll, a switch, or the shell's ``backend-ready``). */
  | { type: 'ready' }
  /** The poll's deadline passed with no server ready. */
  | { type: 'timedOut' }
  /** The shell's status says its server failed to start. */
  | { type: 'backendFailed' }
  /** The shell's ``backend-error``: start-up failed, or the running server died and could not restart. */
  | { type: 'shellError'; message: string | null }
  /** Applying the shell's ``backend-ready`` failed. */
  | { type: 'applyFailed' }
  | { type: 'retry' }
  /** Retry's native restart is done: probe again from the start. */
  | { type: 'retried' }

export const APP_BACKEND_PROBING: AppBackend = { kind: 'probing' }

const ready = (): AppBackend => ({ kind: 'ready' })
const shellError = (_: AppBackend, e: { message: string | null }): AppBackend => ({ kind: 'unavailable', failed: true, message: e.message })
const tookTooLong = (): AppBackend => ({ kind: 'unavailable', failed: false, message: null })

export const appBackendMachine = defineMachine<AppBackend, AppBackendEvent>('app backend', {
  probing: {
    start: () => ({ kind: 'starting', from: 'probing' }),
    ready,
    timedOut: tookTooLong,
    backendFailed: () => ({ kind: 'unavailable', failed: true, message: null }),
    shellError,
    applyFailed: tookTooLong,
  },
  starting: {
    ready,
    startFailed: (s) => (s.from === 'probing' ? APP_BACKEND_PROBING : tookTooLong()),
    // The deadline passed while the start still runs: show the recovery screen.
    timedOut: tookTooLong,
    shellError,
    // The shell's ``backend-ready`` failed to apply while this start runs: it decides.
    applyFailed: (s) => s,
  },
  ready: {
    // A restarted or switched backend starts again over the running app.
    ready: (s) => s,
    // The running app stays on the backend it has.
    applyFailed: (s) => s,
    shellError,
    // A Retry pressed just before the app came up: the app is up either way.
    retried: (s) => s,
    // A start still out when the shell's ``backend-ready`` started the app: it is up.
    startFailed: (s) => s,
  },
  unavailable: {
    // A switch, or a poll that was still out, lands on a server after all.
    start: () => ({ kind: 'starting', from: 'unavailable' }),
    // The shell came up after all (its ``backend-ready``, or a late poll).
    ready,
    // A poll still running after a failed ``backend-ready`` reaches its deadline.
    timedOut: (s) => s,
    backendFailed: (s) => ({ ...s, failed: true }),
    shellError,
    applyFailed: (s) => s,
    // The start the recovery screen interrupted failed after all: nothing changes.
    startFailed: (s) => s,
    retry: (s) => ({ kind: 'retrying', failed: s.failed, message: s.message }),
  },
  retrying: {
    ready,
    timedOut: (s) => s,
    backendFailed: (s) => ({ ...s, failed: true }),
    shellError: (_, e) => ({ kind: 'retrying', failed: true, message: e.message }),
    applyFailed: (s) => s,
    startFailed: (s) => s,
    retried: () => APP_BACKEND_PROBING,
  },
})

/** The recovery screen shows: no server came up. */
export const isBackendUnavailable = (s: AppBackend): boolean => s.kind === 'unavailable' || s.kind === 'retrying'

/** The shell said its start-up failed (not only slow). */
export const backendFailed = (s: AppBackend): boolean =>
  s.kind === 'unavailable' || s.kind === 'retrying' ? s.failed : false

/** What the shell said when it failed, for Copy details. */
export const backendFailureMessage = (s: AppBackend): string | null =>
  s.kind === 'unavailable' || s.kind === 'retrying' ? s.message : null
