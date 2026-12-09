/**
 * The backend this window starts on, from launch until the app runs and
 * after (``useAppBackendBootstrap``; ``web/src/AGENTS.md`` → State machines).
 * ``App`` shows the app once ``ready``, and its loading or recovery screen
 * before that.
 *
 * - ``probing``: asking the shell for its server, polling until it answers
 *   ready (a browser is ready at once).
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
  | { kind: 'ready' }
  | { kind: 'unavailable'; failed: boolean; message: string | null }
  | { kind: 'retrying'; failed: boolean; message: string | null }

export type AppBackendEvent =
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

export const appBackendMachine = defineMachine<AppBackend, AppBackendEvent>('app backend', {
  probing: {
    ready,
    timedOut: () => ({ kind: 'unavailable', failed: false, message: null }),
    backendFailed: () => ({ kind: 'unavailable', failed: true, message: null }),
    shellError,
    applyFailed: () => ({ kind: 'unavailable', failed: false, message: null }),
  },
  ready: {
    // A restarted or switched backend starts again over the running app.
    ready: (s) => s,
    // The running app stays on the backend it has.
    applyFailed: (s) => s,
    shellError,
    // A Retry pressed just before the app came up: the app is up either way.
    retried: (s) => s,
  },
  unavailable: {
    // The shell came up after all (its ``backend-ready``, or a late poll).
    ready,
    // A poll still running after a failed ``backend-ready`` reaches its deadline.
    timedOut: (s) => s,
    backendFailed: (s) => ({ ...s, failed: true }),
    shellError,
    applyFailed: (s) => s,
    retry: (s) => ({ kind: 'retrying', failed: s.failed, message: s.message }),
  },
  retrying: {
    ready,
    timedOut: (s) => s,
    backendFailed: (s) => ({ ...s, failed: true }),
    shellError: (_, e) => ({ kind: 'retrying', failed: true, message: e.message }),
    applyFailed: (s) => s,
    retried: () => APP_BACKEND_PROBING,
  },
})

export const appBackendStep = (s: AppBackend, e: AppBackendEvent): AppBackend => appBackendMachine.transition(s, e)

/** The recovery screen shows: no server came up. */
export const isBackendUnavailable = (s: AppBackend): boolean => s.kind === 'unavailable' || s.kind === 'retrying'

/** The shell said its start-up failed (not only slow). */
export const backendFailed = (s: AppBackend): boolean =>
  s.kind === 'unavailable' || s.kind === 'retrying' ? s.failed : false

/** What the shell said when it failed, for Copy details. */
export const backendFailureMessage = (s: AppBackend): string | null =>
  s.kind === 'unavailable' || s.kind === 'retrying' ? s.message : null
