/**
 * Plugin panels in the Review dock: the rows the launcher and the "+" menu
 * list for them, and the view of a plugin tab. The list follows the plugins'
 * contributions, so a panel a plugin adds or drops shows on Reload, and an
 * open panel's page loads again then.
 */
import type { ReactNode } from 'react'
import { lazySurface } from '@/lib/lazy-surface'
import type { PluginContributionsResponse } from '@/api/client'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { type DockTab, type DockTabOf, pluginPanelTab, pluginTabId } from './dock-tabs'

const PluginPanelView = lazySurface(() => import('../plugins/PluginPanelView'), 'PluginPanelView')
const PluginIcon = lazySurface(() => import('../plugins/plugin-icon'), 'PluginIcon')

/**
 * The panels the "+" menu lists, in its order: each plugin's panels, plugin
 * by plugin. ⌥⌘1… open them by position (``PLUGIN_PANEL_SHORTCUTS``).
 */
export function pluginDockPanels(data: PluginContributionsResponse | undefined) {
  return (data?.plugins ?? []).flatMap((p) => p.panels.map((panel) => ({
    id: pluginTabId(p.plugin, panel.id),
    plugin: p.plugin,
    panel: panel.id,
    title: panel.title,
    icon: panel.icon,
  })))
}

export function usePluginDockPanels(enabled: boolean, openTab: (tab: DockTab) => void) {
  const { data, dataUpdatedAt } = usePluginContributionsQuery(enabled)
  const items = (): { id: string; label: string; icon: ReactNode; run: () => void }[] =>
    pluginDockPanels(data).map((p) => ({
      id: p.id,
      label: p.title,
      icon: <PluginIcon name={p.icon} size={14} />,
      run: () => openTab(pluginPanelTab({ plugin: p.plugin, panel: p.panel, title: p.title, icon: p.icon })),
    }))
  const view = (tab: DockTabOf<'plugin'>) => (
    <PluginPanelView key={tab.id} plugin={tab.plugin} panel={tab.panel} title={tab.title} version={dataUpdatedAt} />
  )
  return { items, view }
}
