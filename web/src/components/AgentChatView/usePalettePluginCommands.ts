/**
 * The palette's Plugins group: each enabled plugin's commands, and an Open
 * entry for each of its panels (with a workspace, where the Review dock is).
 */
import { useMemo } from 'react'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { requestPluginPanel } from '@/stores/usePluginPanelStore'
import type { Command } from '../CommandPalette'
import { runPluginCommand } from '../plugins/run-plugin-command'

export function usePalettePluginCommands({ workspace, sessionId }: { workspace: string | null; sessionId: string | null }): Command[] {
  const { data } = usePluginContributionsQuery()
  return useMemo(() => (data?.plugins ?? []).flatMap((p) => [
    ...p.commands.map((c): Command => ({
      id: `plugin:${p.plugin}/${c.id}`,
      group: 'Plugins',
      label: c.title,
      description: `From the plugin ${p.plugin}`,
      keywords: [p.plugin, ...c.keywords].join(' '),
      action: () => void runPluginCommand(p, c.id, { workspace, sessionId }),
    })),
    ...(workspace
      ? p.panels.map((panel): Command => ({
          id: `plugin-panel:${p.plugin}/${panel.id}`,
          group: 'Plugins',
          label: `Open ${panel.title}`,
          description: `A panel from the plugin ${p.plugin}, in the Review panel`,
          keywords: `${p.plugin} panel dock`,
          action: () => requestPluginPanel({ plugin: p.plugin, panel: panel.id, title: panel.title, icon: panel.icon }),
        }))
      : []),
  ]), [data, workspace, sessionId])
}
