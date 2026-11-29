import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { requestPluginPanel, type PluginPanelTabRequest } from '@/stores/usePluginPanelStore'

/** Show ``panel`` of ``plugin`` in the Review dock, opening the dock first. */
export function openPluginPanel(panel: Omit<PluginPanelTabRequest, 'key'>): void {
  requestPluginPanel(panel)
  dispatchAppEvent(APP_EVENTS.openReviewPanel)
}
