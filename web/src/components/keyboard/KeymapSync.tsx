/**
 * Puts the user's keymap to work: app shortcuts take the user's keys
 * (`applyUserShortcuts`), and each plugin command with a key (the plugin's
 * default or the user's) runs on it, and its label goes to the palette
 * (`usePluginKeysStore`). Plugin keys carry Mod or Ctrl (the
 * server refuses others), and a user key always wins over a plugin's. An
 * app shortcut wins over a plugin key on the same chord (Settings shows the
 * clash), so which one runs never depends on load order.
 * The keymap is applied only once it has loaded: until then, and when the
 * server cannot be reached, the keys stored on this device stay in use.
 * Mounted once at the root, loaded after the first screen.
 */
import { useEffect } from 'react'
import { appShortcutChords, chordOf, shortcutLabel } from '@/lib/app-shortcuts'
import { chordId } from '@/lib/keyboard/chord'
import { usePlatform } from '@/hooks/use-platform'
import { usePluginKeysStore } from '@/stores/usePluginKeysStore'
import { applyUserShortcuts, parseShortcutKey } from '@/lib/keyboard/keymap'
import { useShortcuts, type ShortcutEntry } from '@/lib/keyboard/hooks'
import { useKeybindingsQuery } from '@/queries/useKeybindingsQuery'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { runPluginCommand } from '@/components/plugins/run-plugin-command'
import { pluginKeyBindings } from './keymap-model'

export function KeymapSync() {
  'use no memo' // Entries come from the live shortcut table, which an effect updates after render; memoizing them could miss a remap. Verify before compiling.
  const { data: keymap } = useKeybindingsQuery()
  const { data } = usePluginContributionsQuery()
  useEffect(() => {
    if (keymap) applyUserShortcuts(keymap.bindings)
  }, [keymap])

  const { os } = usePlatform()
  const bindings = pluginKeyBindings(data?.plugins ?? [], keymap?.bindings ?? [])
  const taken = new Set(appShortcutChords().map(chordId))
  const labels = new Map<string, string>()
  const entries: ShortcutEntry[] = []
  for (const binding of bindings) {
    const shortcut = parseShortcutKey(binding.key)
    if (!shortcut) continue
    const chord = chordOf(shortcut)
    if (taken.has(chordId(chord))) continue
    taken.add(chordId(chord))
    labels.set(binding.command, shortcutLabel(shortcut, os))
    entries.push({
      chord,
      handler: () => {
        const state = useAgentStore.getState()
        void runPluginCommand(binding.contribution, binding.commandId, { workspace: state._workspace ?? null, sessionId: state.sessionId ?? null })
      },
    })
  }
  useShortcuts(entries)
  useEffect(() => {
    const current = usePluginKeysStore.getState().labels
    if ([...current].join('|') !== [...labels].join('|')) usePluginKeysStore.setState({ labels })
  })
  return null
}
