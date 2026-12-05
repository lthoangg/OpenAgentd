import { defineMachine } from '@/utils/machine'
import type {
  AttachmentTabRequest,
  DiffTabRequest,
  DockLayoutRequest,
  DockViewRequest,
  PreviewTabRequest,
  TerminalRunRequest,
} from './dock-tabs'

/**
 * What the chat's overlay state (``useOverlayState``) asks of the Review
 * panel, and whether the panel has taken it up.
 *
 * A request is made where the user acts (a shortcut, a click in the
 * transcript) but carried out by the dock, which may not be mounted yet
 * (it mounts in response) or may unmount and mount again later. So each
 * kind of request has its own slot, a small machine:
 *
 * - ``none``: nothing was asked yet.
 * - ``pending``: asked, and the dock has not taken it up. A dock that
 *   mounts now carries it out, once.
 * - ``delivered``: the dock took it up. A dock that mounts later does not
 *   replay it, and a later shortcut does not either: only a new request does.
 *
 * The slots are held together in ``DockRequests``, a map the overlay state
 * keeps in one reducer. Each request carries a key, one more than the last
 * of its slot, which the machine makes.
 */
export interface DockRequestMap {
  /** Open or focus a terminal. */
  terminalOpen: { key: number }
  /** Run a code block's command in a terminal. */
  terminalRun: TerminalRunRequest
  /** Open or focus the Tasks / Schedule / Plan / … tab. */
  view: DockViewRequest
  diff: DiffTabRequest
  preview: PreviewTabRequest
  attachment: AttachmentTabRequest
  /** Split the focused pane. */
  layout: DockLayoutRequest
  /** The user opened the panel: an empty one focuses its launcher. */
  launcherFocus: { key: number }
}

export type DockRequestSlot = keyof DockRequestMap

export type DockRequestState =
  | { kind: 'none' }
  | { kind: 'pending'; request: { key: number } }
  | { kind: 'delivered'; request: { key: number } }

export type DockRequestEvent =
  /** The user asked; ``payload`` is the request without its key. */
  | { type: 'post'; payload: object }
  /** The dock took the request with this key up. */
  | { type: 'deliver'; key: number }

export const NO_DOCK_REQUEST: DockRequestState = { kind: 'none' }

const nextKey = (s: DockRequestState): number => (s.kind === 'none' ? 1 : s.request.key + 1)
const post = (s: DockRequestState, e: Extract<DockRequestEvent, { type: 'post' }>): DockRequestState => ({
  kind: 'pending',
  request: { ...e.payload, key: nextKey(s) },
})

export const dockRequestMachine = defineMachine<DockRequestState, DockRequestEvent>('dock request', {
  none: { post },
  pending: {
    // Asked again before the dock took the first up: the newer one is what it should do.
    post,
    // An acknowledgement of a request that was since replaced does not use the new one up.
    deliver: (s, e) => (e.key === s.request.key ? { kind: 'delivered', request: s.request } : s),
  },
  delivered: {
    post,
    // The same request taken up twice (a dock that mounts twice in a row).
    deliver: (s) => s,
  },
})

/** Every slot's request; a slot never asked has no key. */
export type DockRequests = Readonly<Partial<Record<DockRequestSlot, DockRequestState>>>

export type DockRequestsEvent = { [S in DockRequestSlot]: { slot: S } & ({ type: 'post'; payload: Omit<DockRequestMap[S], 'key'> } | { type: 'deliver'; key: number }) }[DockRequestSlot]

export const NO_DOCK_REQUESTS: DockRequests = {}

/** Moves one slot's request. */
export function dockRequestsStep(requests: DockRequests, event: DockRequestsEvent): DockRequests {
  const current = requests[event.slot] ?? NO_DOCK_REQUEST
  const { slot: _slot, ...move } = event
  const next = dockRequestMachine.transition(current, move as DockRequestEvent)
  if (next === current) return requests
  return { ...requests, [event.slot]: next }
}

/** The request the dock has not taken up yet, or ``null``. */
export function pendingRequest<S extends DockRequestSlot>(requests: DockRequests, slot: S): DockRequestMap[S] | null {
  const state = requests[slot]
  return state?.kind === 'pending' ? (state.request as DockRequestMap[S]) : null
}

/** The pending request's key, or ``0`` (for a slot whose request has nothing but its key). */
export function pendingKey(requests: DockRequests, slot: DockRequestSlot): number {
  return pendingRequest(requests, slot)?.key ?? 0
}
