import { defineMachine } from '@/utils/machine'

/**
 * A surface asked for before the chat view can place it
 * (``useUIStore.overlayRequest``): a ``/scheduler`` or ``/telemetry`` link,
 * the home-screen widget, Usage from the palette or a turn. On a cold start
 * the ask comes before the chat view mounts, so it is kept until the chat
 * view takes it, once. A later ask replaces an earlier one: both are
 * overlays, and only one shows.
 *
 * Automations carries the task it should open on, applied as it is taken.
 */
export type OverlayRequest =
  | { kind: 'none' }
  | { kind: 'scheduler'; taskId: string | null }
  | { kind: 'usage' }

export type AskedOverlay = Exclude<OverlayRequest, { kind: 'none' }>

export type OverlayRequestEvent = { type: 'requested'; request: AskedOverlay } | { type: 'taken' }

export const NO_OVERLAY_REQUEST: OverlayRequest = { kind: 'none' }

const asked = {
  requested: (_: OverlayRequest, e: { request: AskedOverlay }): OverlayRequest => e.request,
  taken: (): OverlayRequest => NO_OVERLAY_REQUEST,
}

export const overlayRequestMachine = defineMachine<OverlayRequest, OverlayRequestEvent>('overlay request', {
  // ``taken`` with nothing asked is refused with ``can``: two chat views (or
  // a remount's timer) may both try to take one request.
  none: { requested: asked.requested },
  scheduler: asked,
  usage: asked,
})

/**
 * When the chat view serves a request: at once, or after the moment a
 * restored workspace takes to arrive (the request then opens in the canvas,
 * not as an overlay).
 *
 * - With a workspace there is nothing to wait for.
 * - A phone lands on Chats, which never restores a workspace.
 * - A Usage overlay already up takes a new range or trace at once.
 */
export function serveOverlayRequestWhen(
  request: AskedOverlay,
  { workspace, phone, usageUp }: { workspace: boolean; phone: boolean; usageUp: boolean },
): 'now' | 'afterSettle' {
  if (workspace || phone) return 'now'
  if (request.kind === 'usage' && usageUp) return 'now'
  return 'afterSettle'
}
