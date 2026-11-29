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
  /** Monotonic; the dock handles each key once. */
  key: number
}

interface PluginPanelStore {
  request: PluginPanelTabRequest | null
}

export const usePluginPanelStore = create<PluginPanelStore>(() => ({ request: null }))

/** The last request key the dock acted on. */
export const pluginPanelHandledKey: { current: number | null } = { current: 0 }

/** Record a request to show ``panel`` of ``plugin``; ``openPluginPanel`` also opens the dock. */
export function requestPluginPanel(panel: Omit<PluginPanelTabRequest, 'key'>): void {
  usePluginPanelStore.setState((state) => ({ request: { ...panel, key: (state.request?.key ?? 0) + 1 } }))
}
