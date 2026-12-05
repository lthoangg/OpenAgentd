import { defineMachine } from '@/utils/machine'
import type { AppBackendStatus } from '@/lib/app-backend'

/**
 * The computer list's own life (``AppBackendPanel``): the first read of the
 * server list, and the one thing it may be doing at a time.
 *
 * ``loading`` until the shell has answered once. After that the list is
 * ``idle``, or busy with exactly one action: ``busy`` (a connection test, a
 * switch, a save, a removal…) or ``scanning`` (the camera). The status the
 * list shows lives in every ready state, so nothing can be busy with no list
 * to be busy on, and a second action while one runs is refused (``can`` says
 * so) instead of started.
 *
 * Two counters drop stale replies:
 * - ``seq`` numbers the actions; an action ends with its own ``id``, so a
 *   reply from one that is no longer the running one is dropped.
 * - ``rev`` counts the statuses an action wrote; a list read carries the
 *   ``rev`` it started at and is dropped when an action's newer status
 *   landed first.
 *
 * The add or edit form keeps its own machine (``server-form-state.ts``): its
 * fields and the result of a test live there. A connection test is an action
 * of this list and not a state of the form because it locks the whole list
 * (Use, Remove…) and not only the form.
 */
export type PanelOp = 'test' | 'connect' | 'use' | 'save' | 'stop' | 'remove' | 'enable'

interface Ready {
  /** ``null``: the shell has no status (a browser build). */
  status: AppBackendStatus | null
  rev: number
  seq: number
}

export type ServerPanelState =
  | { kind: 'loading' }
  | ({ kind: 'idle' } & Ready)
  | ({ kind: 'busy'; op: PanelOp; id: number } & Ready)
  | ({ kind: 'scanning'; id: number } & Ready)

export type ServerPanelEvent =
  /** A read of the list; ``rev`` is the one it started at. */
  | { type: 'loaded'; status: AppBackendStatus | null; rev: number }
  | { type: 'begin'; op: PanelOp }
  | { type: 'scan' }
  /** The action ``id`` ended. */
  | { type: 'settle'; id: number }
  /** The action ``id`` ended with a new status. */
  | { type: 'commit'; id: number; status: AppBackendStatus | null }

export const PANEL_LOADING: ServerPanelState = { kind: 'loading' }

type Live = Extract<ServerPanelState, { kind: 'busy' | 'scanning' }>
type Settled = Extract<ServerPanelState, { kind: 'idle' }>

const idle = (s: Ready, status: AppBackendStatus | null = s.status, rev: number = s.rev): Settled => ({
  kind: 'idle',
  status,
  rev,
  seq: s.seq,
})

/** A list read lands unless an action's status overtook it. */
function read<S extends Exclude<ServerPanelState, { kind: 'loading' }>>(s: S, e: Extract<ServerPanelEvent, { type: 'loaded' }>): S {
  return e.rev === s.rev ? { ...s, status: e.status } : s
}

const running = {
  loaded: read,
  // A reply from an action that is not this one is dropped.
  settle: (s: Live, e: Extract<ServerPanelEvent, { type: 'settle' }>): ServerPanelState => (e.id === s.id ? idle(s) : s),
}

export const serverPanelMachine = defineMachine<ServerPanelState, ServerPanelEvent>('server panel', {
  loading: {
    loaded: (_, e) => ({ kind: 'idle', status: e.status, rev: 0, seq: 0 }),
  },
  idle: {
    loaded: read,
    begin: (s, e) => ({ ...s, kind: 'busy', op: e.op, id: s.seq + 1, seq: s.seq + 1 }),
    scan: (s) => ({ ...s, kind: 'scanning', id: s.seq + 1, seq: s.seq + 1 }),
    // Replies from an action that already ended: nothing is running to take them.
    settle: (s) => s,
    commit: (s) => s,
  },
  busy: {
    ...running,
    commit: (s, e) => (e.id === s.id ? idle(s, e.status, s.rev + 1) : s),
  },
  scanning: running,
})

export const serverPanelStep = (s: ServerPanelState, e: ServerPanelEvent): ServerPanelState => serverPanelMachine.transition(s, e)

/** The status the list shows; ``null`` before the first read, and in a browser. */
export const panelStatus = (s: ServerPanelState): AppBackendStatus | null => (s.kind === 'loading' ? null : s.status)
export const isPanelLoaded = (s: ServerPanelState): boolean => s.kind !== 'loading'
/** An action runs: the list's buttons wait. */
export const isPanelLocked = (s: ServerPanelState): boolean => s.kind === 'busy' || s.kind === 'scanning'
/** The ``rev`` a list read starts at. */
export const panelRev = (s: ServerPanelState): number => (s.kind === 'loading' ? 0 : s.rev)
/** The camera viewfinder is up. */
export const isPanelScanning = (s: ServerPanelState): boolean => s.kind === 'scanning'
/** The id of the action running now, if one does. */
export const panelActionId = (s: ServerPanelState): number | null => (s.kind === 'busy' || s.kind === 'scanning' ? s.id : null)
