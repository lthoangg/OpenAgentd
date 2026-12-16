import { create } from 'zustand'

/**
 * The key that runs each plugin command (`plugin.<plugin>.<command>` → its
 * label, "⌥⌘R"), the user's else the plugin's. `KeymapSync`, which loads
 * after the first screen, fills it; the palette reads it, so the keymap code
 * stays out of the startup bundle.
 */
export const usePluginKeysStore = create<{ labels: ReadonlyMap<string, string> }>(() => ({ labels: new Map() }))
