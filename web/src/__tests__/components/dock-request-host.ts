import { useReducer } from 'react'
import {
  NO_DOCK_REQUESTS,
  dockRequestsStep,
  pendingKey,
  pendingRequest,
  type DockRequestsEvent,
} from '@/components/WorkspacePanel/dock-requests-state'

/**
 * The shell's side of the Review panel's requests, as ``useOverlayState``
 * holds them: the machine in one reducer, the pending requests as the
 * panel's props, and the panel's "taken up" report moving them to delivered.
 * ``posts`` are requests made before the panel mounts.
 */
export function useDockHost(posts: DockRequestsEvent[] = []) {
  const [requests, move] = useReducer(dockRequestsStep, posts, (initial) => initial.reduce(dockRequestsStep, NO_DOCK_REQUESTS))
  return {
    requests,
    post: move,
    panelProps: {
      terminalOpenKey: pendingKey(requests, 'terminalOpen'),
      terminalRunRequest: pendingRequest(requests, 'terminalRun'),
      viewRequest: pendingRequest(requests, 'view'),
      diffRequest: pendingRequest(requests, 'diff'),
      previewRequest: pendingRequest(requests, 'preview'),
      attachmentRequest: pendingRequest(requests, 'attachment'),
      layoutRequest: pendingRequest(requests, 'layout'),
      launcherFocusKey: pendingKey(requests, 'launcherFocus'),
      onRequestHandled: (slot: DockRequestsEvent['slot'], key: number) => move({ slot, type: 'deliver', key } as DockRequestsEvent),
    },
  }
}
