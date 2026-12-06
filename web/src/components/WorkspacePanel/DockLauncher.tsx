/**
 * DockLauncher — what an empty review dock shows.
 *
 * The dock starts with no tabs (Git opens on demand, like any other tab),
 * so this lists everything it can open, each with its shortcut. The tab
 * strip's "+" menu lists the same rows (``dockOpenItems``), so a tab can be
 * opened while others are open too: on a phone it is the only way to reach
 * Git once the Plan is showing.
 */
import { Fragment, type KeyboardEvent, type ReactNode } from 'react'
import { Activity, CalendarClock, ChevronRight, FileText, GitCompare, Globe, ListTodo, MessageCircleQuestion, Search, Target, TerminalSquare } from 'lucide-react'

import type { OS } from '@/hooks/use-platform'
import { APP_SHORTCUTS, shortcutLabel } from '@/lib/app-shortcuts'

export interface DockOpenItem {
  id: string
  label: string
  icon: ReactNode
  shortcut?: string
  /** Views open as their own tabs; tools start something new. */
  group: 'view' | 'tool'
  /** A singleton tab that is already in the strip (picking it shows it). */
  open?: boolean
  /** How many things it holds (changed files), shown on a phone's row. */
  count?: number
  run: () => void
}

/** What the dock can open; omitted handlers drop their row. */
export interface DockOpenActions {
  /** Project workspaces only: chat workspaces are not repositories. */
  onOpenGit?: () => void
  onOpenPlan?: () => void
  onOpenResult?: () => void
  onOpenTasks?: () => void
  onOpenSideQuestions?: () => void
  onOpenSchedule?: () => void
  onOpenUsage?: () => void
  onOpenTerminal?: () => void
  onOpenPreview?: () => void
  onOpenFile?: () => void
  /** Panels plugins add; listed after the app's own views. */
  pluginPanels?: { id: string; label: string; icon: ReactNode; run: () => void }[]
}

/**
 * The rows of the launcher and the tab strip's "+" menu, in order: views,
 * then tools. ``toolsFirst`` is for a place without Git (Chat, a plain
 * folder), where files are what the panel can show: Find file…, Preview and
 * Terminal lead, and the views follow.
 */
export function dockOpenItems(
  os: OS,
  actions: DockOpenActions,
  openIds: ReadonlySet<string> = new Set(),
  counts: Readonly<Record<string, number>> = {},
  { toolsFirst = false }: { toolsFirst?: boolean } = {},
): DockOpenItem[] {
  const views: DockOpenItem[] = []
  const tools: DockOpenItem[] = []
  const view = (id: string, label: string, icon: ReactNode, run: (() => void) | undefined, shortcut?: string) => {
    if (run) views.push({ id, label, icon, shortcut, group: 'view', open: openIds.has(id), count: counts[id], run })
  }
  const tool = (id: string, label: string, icon: ReactNode, run: (() => void) | undefined, shortcut?: string) => {
    if (run) tools.push({ id, label, icon, shortcut, group: 'tool', run })
  }
  view('review', 'Git', <GitCompare size={14} aria-hidden="true" />, actions.onOpenGit, shortcutLabel(APP_SHORTCUTS.openGit, os))
  view('plan', 'Plan', <FileText size={14} aria-hidden="true" />, actions.onOpenPlan)
  view('result', 'Result', <Target size={14} aria-hidden="true" />, actions.onOpenResult)
  view('tasks', 'Tasks', <ListTodo size={14} aria-hidden="true" />, actions.onOpenTasks)
  view('btw', 'Side questions', <MessageCircleQuestion size={14} aria-hidden="true" />, actions.onOpenSideQuestions)
  view('schedule', 'Automations', <CalendarClock size={14} aria-hidden="true" />, actions.onOpenSchedule)
  view('usage', 'Usage', <Activity size={14} aria-hidden="true" />, actions.onOpenUsage)
  for (const panel of actions.pluginPanels ?? []) view(panel.id, panel.label, panel.icon, panel.run)
  tool('terminal', 'Terminal', <TerminalSquare size={14} aria-hidden="true" />, actions.onOpenTerminal)
  tool('preview', 'Browser', <Globe size={14} aria-hidden="true" />, actions.onOpenPreview)
  tool('file', 'Find file…', <Search size={14} aria-hidden="true" />, actions.onOpenFile, shortcutLabel(APP_SHORTCUTS.quickOpen, os))
  return toolsFirst ? [...[...tools].reverse(), ...views] : [...views, ...tools]
}

/** Up/Down (wrapping), Home and End move between the launcher's rows, as in a menu. */
function moveBetweenRows(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
  const at = rows.indexOf(document.activeElement as HTMLButtonElement)
  if (at < 0 || rows.length === 0) return
  const next = event.key === 'ArrowDown' ? (at + 1) % rows.length
    : event.key === 'ArrowUp' ? (at - 1 + rows.length) % rows.length
      : event.key === 'Home' ? 0
        : event.key === 'End' ? rows.length - 1
          : -1
  if (next < 0) return
  event.preventDefault()
  rows[next].focus()
}

/**
 * The empty dock: every row of the "+" menu (``dockOpenItems``), views then a
 * hairline then tools, so nothing needs the menu while there is room to list it.
 * Opened empty, the panel puts focus on its first row (see ``WorkspacePanel``).
 */
/** A phone names the rows by what they hold (mockup J7 7.1). */
export const PHONE_LABELS: Record<string, string> = {}

export function DockLauncher({ items, phone = false }: { items: DockOpenItem[]; phone?: boolean }) {
  if (phone) {
    // An iOS grouped list: views, then tools, each a 44pt row with a count
    // and a chevron.
    // In the order the rows came in: tools lead where there is no Git.
    const order: DockOpenItem['group'][] = items[0]?.group === 'tool' ? ['tool', 'view'] : ['view', 'tool']
    const groups = order.map((group) => ({ group, rows: items.filter((row) => row.group === group) })).filter(({ rows }) => rows.length > 0)
    return (
      <div data-dock-launcher="phone" className="flex h-full flex-col gap-5 overflow-x-hidden overflow-y-auto px-4 pt-4 pb-4">
        {groups.map(({ group, rows }) => (
          <div key={group} role="group" aria-label={group === 'view' ? 'Views' : 'Tools'} className="flex flex-col divide-y divide-(--color-border) overflow-hidden rounded-md bg-(--bg-card)">
            {rows.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={row.run}
                className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm text-(--color-text) transition-colors duration-(--motion-instant) active:bg-(--bg-key)"
              >
                <span className="text-(--color-text-2)">{row.icon}</span>
                <span className="flex-1">{PHONE_LABELS[row.id] ?? row.label.replace(/…$/, '')}</span>
                {row.count !== undefined && row.count > 0 && (
                  <span className="text-sm tabular-nums text-(--color-text-muted)">{row.count}</span>
                )}
                <ChevronRight size={16} aria-hidden="true" className="text-(--color-text-subtle)" />
              </button>
            ))}
          </div>
        ))}
      </div>
    )
  }
  return (
    <div data-dock-launcher className="flex h-full flex-col overflow-x-hidden overflow-y-auto px-4 pt-[12vh] pb-4 md:items-center">
      <div role="group" aria-labelledby="dock-launcher-title" onKeyDown={moveBetweenRows} className="flex w-full max-w-64 flex-col gap-0.5">
        <h2 id="dock-launcher-title" className="mb-2 px-2 text-xs font-medium text-(--color-text-2)">
          Open in Review panel
        </h2>
        {items.map((row, index) => (
          <Fragment key={row.id}>
            {index > 0 && items[index - 1].group !== row.group && (
              <div aria-hidden="true" data-launcher-divider="" className="mx-2 my-1 border-t border-(--color-border-subtle)" />
            )}
            <button
              type="button"
              aria-label={row.shortcut ? `${row.label} (${row.shortcut})` : row.label}
              onClick={row.run}
              className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-xs text-(--color-text-muted) transition-colors duration-(--motion-instant) hover:bg-(--bg-key) hover:text-(--color-text) focus-key:bg-(--bg-key) focus-visible:text-(--color-text) pointer-coarse:h-9"
            >
              {row.icon}
              <span className="flex-1">{row.label}</span>
              {row.shortcut && (
                // Phones have no keyboard to press it with.
                <kbd aria-hidden="true" className="hidden font-mono text-meta text-(--color-text-subtle) md:inline">{row.shortcut}</kbd>
              )}
            </button>
          </Fragment>
        ))}
      </div>
    </div>
  )
}
