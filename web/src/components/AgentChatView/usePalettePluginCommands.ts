/**
 * The palette's Plugins group: each enabled plugin's commands with the key
 * that runs them (the user's, else the plugin's), an Open entry for each of
 * its panels (with a workspace, where the Review dock is), and its settings.
 */
import { useMemo } from 'react'
import { PLUGIN_PANEL_SHORTCUTS } from '@/lib/app-shortcuts'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { usePluginKeysStore } from '@/stores/usePluginKeysStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { openPluginPanel } from '../plugins/open-plugin-panel'
import type { Command } from '../CommandPalette'
import { runPluginCommand } from '../plugins/run-plugin-command'

export function usePalettePluginCommands({ workspace, sessionId }: { workspace: string | null; sessionId: string | null }): Command[] {
  const { data } = usePluginContributionsQuery()
  const keys = usePluginKeysStore((s) => s.labels)
  const shortcut = useShortcutLabel()
  return useMemo(() => {
    const plugins = data?.plugins ?? []
    // Panels take ⌥⌘1… in the canvas menu's order: plugin by plugin.
    let slot = 0
    return plugins.flatMap((p) => [
      ...p.commands.map((c): Command => ({
        id: `plugin:${p.plugin}/${c.id}`,
        group: 'Plugins',
        label: c.title,
        description: `From the plugin ${p.plugin}`,
        keywords: [p.plugin, ...c.keywords].join(' '),
        shortcut: keys.get(`plugin.${p.plugin}.${c.id}`),
        action: () => void runPluginCommand(p, c.id, { workspace, sessionId }),
      })),
      ...(workspace
        ? p.panels.map((panel): Command => {
          const key = PLUGIN_PANEL_SHORTCUTS[slot++]
          return {
            id: `plugin-panel:${p.plugin}/${panel.id}`,
            group: 'Plugins',
            label: `Open ${panel.title}`,
            description: `A panel from the plugin ${p.plugin}, in the canvas`,
            keywords: `${p.plugin} panel dock`,
            shortcut: key && shortcut(key),
            action: () => openPluginPanel({ plugin: p.plugin, panel: panel.id, title: panel.title, icon: panel.icon }),
          }
        })
        : []),
      ...(p.settings || p.settings_page
        ? [{
            id: `plugin-settings:${p.plugin}`,
            group: 'Plugins',
            label: `${p.plugin} settings`,
            description: 'Settings → Plugins',
            keywords: `${p.plugin} plugin settings configure`,
            action: () => useSettingsStore.getState().openSettings('plugins'),
          }]
        : []),
    ])
  }, [data, keys, shortcut, workspace, sessionId])
}
