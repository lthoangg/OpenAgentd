import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { type CommandTabRequest, useCommandTabStore } from '@/stores/useCommandTabStore'

/** Show command ``number`` of ``sessionId`` in the dock, opening the dock first. */
export function openCommandOutput(command: Omit<CommandTabRequest, 'key'>): void {
  useCommandTabStore.setState((state) => ({ request: { ...command, key: (state.request?.key ?? 0) + 1 } }))
  dispatchAppEvent(APP_EVENTS.openReviewPanel)
}
