/**
 * Requests to show a background command's output in the Review dock, from
 * the waiting list, a shell tool card or an end report. The dock may not be
 * mounted yet (it opens on the request), so the request waits here and the
 * dock takes it when it mounts; ``commandTabHandledKey`` outlives the dock,
 * so a request opens its tab once.
 */
import { create } from 'zustand'

import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'

export interface CommandTabRequest {
  sessionId: string
  number: number
  /** What the agent called it, else the command. */
  title: string
  /** Monotonic; the dock handles each key once. */
  key: number
}

interface CommandTabStore {
  request: CommandTabRequest | null
}

export const useCommandTabStore = create<CommandTabStore>(() => ({ request: null }))

/** The last request key the dock acted on. */
export const commandTabHandledKey: { current: number | null } = { current: 0 }

/** Show command ``number`` of ``sessionId`` in the dock, opening the dock first. */
export function openCommandOutput(command: Omit<CommandTabRequest, 'key'>): void {
  useCommandTabStore.setState((state) => ({ request: { ...command, key: (state.request?.key ?? 0) + 1 } }))
  dispatchAppEvent(APP_EVENTS.openReviewPanel)
}
