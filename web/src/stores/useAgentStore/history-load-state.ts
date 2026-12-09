/**
 * Opening a saved session's history (``web/src/AGENTS.md`` → State machines):
 * whether its transcript is known yet.
 *
 * - ``none``: a draft, with no history to wait for.
 * - ``loading``: a saved session opened, its first page not here yet. The
 *   transcript shows its outline, not the empty "Ask anything" state.
 * - ``loaded``: a first page landed (or the session was created here, so
 *   it is known to be empty). Only here may an empty transcript read as an
 *   empty chat.
 * - ``unavailable``: the first page failed. ``transient`` is a dropped
 *   connection or a gateway error, which clears on its own; the transcript
 *   says it could not load the chat and offers Retry, rather than passing a
 *   saved chat off as an empty one.
 *
 * A reload of a session already loaded that fails keeps ``loaded``: the
 * transcript on screen is still right, and the ``load`` failure slot reports
 * an error that is not transient.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore } from './types'

export type HistoryLoad =
  | { kind: 'none' }
  | { kind: 'loading' }
  | { kind: 'loaded' }
  | { kind: 'unavailable'; error: string; transient: boolean }

export type HistoryLoadEvent =
  /** Another session opened (``saved``) or a draft started. */
  | { type: 'reset'; saved: boolean }
  /** Created here just now: nothing to load, known empty. */
  | { type: 'created' }
  /** A first page landed. */
  | { type: 'landed' }
  /** The first page did not come. */
  | { type: 'failed'; error: string; transient: boolean }
  /** The person asked to try again. */
  | { type: 'retry' }

export const HISTORY_LOAD_NONE: HistoryLoad = { kind: 'none' }

const LOADING: HistoryLoad = { kind: 'loading' }
const LOADED: HistoryLoad = { kind: 'loaded' }
const reset = (_s: HistoryLoad, e: { saved: boolean }): HistoryLoad => (e.saved ? LOADING : HISTORY_LOAD_NONE)
const failed = (_s: HistoryLoad, e: { error: string; transient: boolean }): HistoryLoad => ({ kind: 'unavailable', error: e.error, transient: e.transient })

export const historyLoadMachine = defineMachine<HistoryLoad, HistoryLoadEvent>('history load', {
  none: {
    reset,
    created: () => LOADED,
    // A load with no open first: the page is the session's.
    landed: () => LOADED,
    failed,
  },
  loading: {
    reset,
    created: () => LOADED,
    landed: () => LOADED,
    failed,
  },
  loaded: {
    reset,
    created: () => LOADED,
    landed: (s) => s,
    // A reload that failed: what is on screen still stands.
    failed: (s) => s,
  },
  unavailable: {
    reset,
    created: () => LOADED,
    // A reload from elsewhere (a reconnect) brought it after all.
    landed: () => LOADED,
    failed,
    retry: () => LOADING,
  },
})

/** The first page is on its way: show the transcript's outline. */
export function isHistoryLoading(load: HistoryLoad): boolean {
  return load.kind === 'loading'
}

/** An empty transcript is the chat's real content, not a load still out or one that failed. */
export function isHistoryKnown(load: HistoryLoad): boolean {
  return load.kind === 'loaded' || load.kind === 'none'
}

/** Why the first page did not come, or null. */
export function historyUnavailable(load: HistoryLoad): { error: string; transient: boolean } | null {
  return load.kind === 'unavailable' ? { error: load.error, transient: load.transient } : null
}

export function applyHistoryLoad(draft: Pick<AgentStore, 'historyLoad'>, event: HistoryLoadEvent): void {
  draft.historyLoad = historyLoadMachine.transition(draft.historyLoad, event)
}
