/**
 * Plugin panels in the Review dock: the rows the launcher and the "+" menu
 * list for them, and the view of a plugin tab. The list follows the plugins'
 * contributions, so a panel a plugin adds or drops shows on Reload, and an
 * open panel's page loads again then.
 */
import type { ReactNode } from 'react'
import { lazySurface } from '@/lib/lazy-surface'
import { usePluginContributionsQuery } from '@/queries/usePluginContributionsQuery'
import { type DockTab, type DockTabOf, pluginPanelTab, pluginTabId } from './dock-tabs'
import type { PaneId } from './dock-panes'

const PluginPanelView = lazySurface(() => import('../plugins/PluginPanelView'), 'PluginPanelView')
const PluginIcon = lazySurface(() => import('../plugins/plugin-icon'), 'PluginIcon')

export function usePluginDockPanels(enabled: boolean, openTab: (tab: DockTab, options?: { pane?: PaneId }) => void) {
  const { data, dataUpdatedAt } = usePluginContributionsQuery(enabled)
  const items = (pane: PaneId): { id: string; label: string; icon: ReactNode; run: () => void }[] =>
    (data?.plugins ?? []).flatMap((p) => p.panels.map((panel) => ({
      id: pluginTabId(p.plugin, panel.id),
      label: panel.title,
      icon: <PluginIcon name={panel.icon} size={14} />,
      run: () => openTab(pluginPanelTab({ plugin: p.plugin, panel: panel.id, title: panel.title, icon: panel.icon }), { pane }),
    })))
  const view = (tab: DockTabOf<'plugin'>) => (
    <PluginPanelView key={tab.id} plugin={tab.plugin} panel={tab.panel} title={tab.title} version={dataUpdatedAt} />
  )
  return { items, view }
}
