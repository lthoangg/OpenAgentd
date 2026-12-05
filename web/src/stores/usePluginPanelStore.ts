/**
 * Requests to show a plugin's panel in the Review dock, from the palette or
 * a plugin command's ``openPanel`` (through ``openPluginPanel``). The dock may not be mounted yet (it
 * opens on the request), so the request waits here and the dock takes it
 * when it mounts; ``pluginPanelHandledKey`` outlives the dock, so a request
 * opens its tab once.
 */
import { create } from 'zustand'

/** Open a plugin's panel (from the palette or a plugin command). */
export interface PluginPanelTabRequest {
  plugin: string
  panel: string
  title: string
  icon: string | null
  placement?: 'dock' | 'page'
  /** Monotonic; the dock handles each key once. */
  key: number
}

export interface PluginUiEventMessage {
  plugin: string
  panel: string
  event: string
  payload: unknown
  seq: number
}

interface PluginPanelStore {
  request: PluginPanelTabRequest | null
  lastEvent: PluginUiEventMessage | null
}

export const usePluginPanelStore = create<PluginPanelStore>(() => ({ request: null, lastEvent: null }))

/** The last request key the dock acted on. */
export const pluginPanelHandledKey: { current: number | null } = { current: 0 }

/** Record a request to show ``panel`` of ``plugin``; ``openPluginPanel`` also opens the dock. */
export function requestPluginPanel(panel: Omit<PluginPanelTabRequest, 'key'>): void {
  usePluginPanelStore.setState((state) => ({ request: { ...panel, key: (state.request?.key ?? 0) + 1 } }))
}

/** Deliver a live `plugin_ui_event` to matching open `PluginPanelView` frames. */
export function pushPluginUiEvent(plugin: string, panel: string, event: string, payload: unknown): void {
  usePluginPanelStore.setState((state) => ({
    lastEvent: { plugin, panel, event, payload, seq: (state.lastEvent?.seq ?? 0) + 1 },
  }))
}
