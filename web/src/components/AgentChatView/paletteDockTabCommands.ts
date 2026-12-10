/**
 * The command palette's Switch tab…: the canvas's open tabs, nothing else.
 * ⌘T opens the palette on this page (``SWITCH_TAB_COMMAND_ID``).
 *
 * Pure so the list is testable; ``useCommandPalette`` reads the tabs the
 * dock publishes (``dock-tab-list``) and shows the canvas on a pick.
 */
import type { Command } from '../CommandPalette'
import { dockTabTooltip, type DockTab } from '../WorkspacePanel/dock-tabs'
import type { DockTabList } from '../WorkspacePanel/dock-tab-list'

export const SWITCH_TAB_COMMAND_ID = 'switch-tab'

/** What a tab with no path or subject of its own is called in its row. */
const KIND: Partial<Record<DockTab['type'], string>> = { terminal: 'Terminal' }

function tabCommand(tab: DockTab, current: boolean, pick: (id: string) => void): Command {
  const detail = dockTabTooltip(tab) ?? KIND[tab.type]
  const description = [current ? 'Current tab' : null, detail].filter(Boolean).join(' · ')
  return {
    id: `tab:${tab.id}`,
    label: tab.title,
    description: description || undefined,
    keywords: tab.type,
    action: () => pick(tab.id),
  }
}

export function buildDockTabCommands(
  list: DockTabList | null,
  options: { shortcut?: string; pick: (id: string) => void },
): Command[] {
  const tabs = list?.tabs ?? []
  return [{
    id: SWITCH_TAB_COMMAND_ID,
    group: 'View',
    label: 'Switch tab…',
    description: 'Go to one of the tabs open in the canvas',
    keywords: 'canvas dock panel tabs go to',
    shortcut: options.shortcut,
    page: {
      placeholder: 'Search open tabs…',
      commands: tabs.map((tab) => tabCommand(tab, tab.id === list?.activeId, options.pick)),
      empty: 'No tabs open in the canvas',
    },
    action: () => {},
  }]
}
