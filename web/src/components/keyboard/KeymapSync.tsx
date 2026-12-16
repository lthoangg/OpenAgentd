/**
 * Puts the user's keymap to work: app shortcuts take the user's keys
 * (`applyUserShortcuts`), and each plugin command with a key (the plugin's
 * default or the user's) runs on it. Plugin keys carry Mod or Ctrl (the
 * server refuses others), and a user key always wins over a plugin's.
 * Mounted once at the root, loaded after the first screen.
 */
import { useEffect } from 'react'
import { chordOf } from '@/lib/app-shortcuts'
import { applyUserShortcuts, parseShortcutKey } from '@/lib/keyboard/keymap'
import { useShortcuts, type ShortcutEntry } from '@/lib/keyboard/hooks'
import { useKeybindingsQuery } from '@/queries/useKeybindingsQuery'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { useAgentStore } from '@/stores/useAgentStore'
import { runPluginCommand } from '@/components/plugins/run-plugin-command'
import { pluginKeyBindings } from './keymap-model'

export function KeymapSync() {
  const { keymap } = useKeybindingsQuery()
  const { data } = usePluginContributionsQuery()
  useEffect(() => {
    applyUserShortcuts(keymap.bindings)
  }, [keymap])

  const entries: ShortcutEntry[] = []
  for (const binding of pluginKeyBindings(data?.plugins ?? [], keymap.bindings)) {
    const shortcut = parseShortcutKey(binding.key)
    if (!shortcut) continue
    entries.push({
      chord: chordOf(shortcut),
      handler: () => {
        const state = useAgentStore.getState()
        void runPluginCommand(binding.contribution, binding.commandId, { workspace: state._workspace ?? null, sessionId: state.sessionId ?? null })
      },
    })
  }
  useShortcuts(entries)
  return null
}
