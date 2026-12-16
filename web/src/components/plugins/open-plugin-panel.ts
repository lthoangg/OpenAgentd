import { APP_EVENTS, dispatchAppEvent } from '@/lib/app-events'
import { requestPluginPanel, type PluginPanelTabRequest } from '@/stores/usePluginPanelStore'

/** Show ``panel`` of ``plugin`` in the Review dock, opening the dock first (or as a floating popover when ``floating``). */
export function openPluginPanel(panel: Omit<PluginPanelTabRequest, 'key'>, floating = false): void {
  if (floating) {
    window.dispatchEvent(new CustomEvent('oa:plugin-float', { detail: panel }))
    return
  }
  requestPluginPanel(panel)
  dispatchAppEvent(APP_EVENTS.openReviewPanel)
}
