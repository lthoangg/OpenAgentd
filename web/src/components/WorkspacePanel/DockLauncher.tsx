/**
 * DockLauncher — what an empty canvas shows.
 *
 * The canvas starts with no tabs (Changes opens on demand, like any other
 * tab). On desktop and tablet it says "No tab open" and points a dotted arrow
 * at the strip's "+", whose menu lists everything it can open
 * (``dockOpenItems``). A phone's "+" sits in its page bar
 * (``PhoneReviewBar``), so an empty phone canvas lists those rows itself,
 * one tap each. Automations and Usage are the whole computer's, not this
 * chat's: they come last, in their own "On <computer>" group.
 */
import { useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import { Kbd } from '@/components/ui/kbd'

import type { AppShortcutName } from '@/lib/app-shortcuts'
import { useShortcutLabel } from '@/lib/keyboard/hooks'
import { DockEmptyArrow } from './DockEmptyArrow'

export interface DockOpenItem {
  id: string
  label: string
  shortcut?: string
  /** Views open as their own tabs; tools start something new; the computer's own views come last. */
  group: 'view' | 'tool' | 'computer'
  /** A singleton tab that is already in the strip (picking it shows it). */
  open?: boolean
  /** How many things it holds (changed files), shown on a phone's row. */
  count?: number
  run: () => void
}

/** What the dock can open; omitted handlers drop their row. */
export interface DockOpenActions {
  /** Project workspaces only: chat workspaces are not repositories. */
  onOpenChanges?: () => void
  /** Project workspaces only, as Changes. */
  onOpenHistory?: () => void
  onOpenPlan?: () => void
  onOpenResult?: () => void
  onOpenSideQuestions?: () => void
  onOpenSchedule?: () => void
  onOpenUsage?: () => void
  onOpenTerminal?: () => void
  onOpenPreview?: () => void
  onOpenFile?: () => void
  /** Panels plugins add; listed after the app's own views. */
  pluginPanels?: { id: string; label: string; run: () => void }[]
}

/**
 * The rows of the launcher and the tab strip's "+" menu, in order: views,
 * then tools, then the computer's (Automations, Usage). ``toolsFirst`` is for
 * a desktop place without Git (Chat, a plain folder), where files are what
 * the panel can show: Find file…, Preview and Terminal lead, and the views
 * follow. A phone keeps one order everywhere.
 */
export function dockOpenItems(
  shortcut: (name: AppShortcutName) => string,
  actions: DockOpenActions,
  openIds: ReadonlySet<string> = new Set(),
  counts: Readonly<Record<string, number>> = {},
  { toolsFirst = false }: { toolsFirst?: boolean } = {},
): DockOpenItem[] {
  const views: DockOpenItem[] = []
  const tools: DockOpenItem[] = []
  const computer: DockOpenItem[] = []
  const view = (id: string, label: string, run: (() => void) | undefined, keys?: string, into = views) => {
    if (run) into.push({ id, label, shortcut: keys, group: into === computer ? 'computer' : 'view', open: openIds.has(id), count: counts[id], run })
  }
  const tool = (id: string, label: string, run: (() => void) | undefined, keys?: string) => {
    if (run) tools.push({ id, label, shortcut: keys, group: 'tool', run })
  }
  view('review', 'Changes', actions.onOpenChanges, shortcut('openGit'))
  view('history', 'History', actions.onOpenHistory)
  view('plan', 'Plan', actions.onOpenPlan)
  view('result', 'Result', actions.onOpenResult)
  view('btw', 'Side questions', actions.onOpenSideQuestions)
  for (const panel of actions.pluginPanels ?? []) view(panel.id, panel.label, panel.run)
  tool('terminal', 'Terminal', actions.onOpenTerminal)
  tool('preview', 'Preview', actions.onOpenPreview)
  tool('file', 'Find file…', actions.onOpenFile, shortcut('quickOpen'))
  view('schedule', 'Automations', actions.onOpenSchedule, undefined, computer)
  view('usage', 'Usage', actions.onOpenUsage, undefined, computer)
  return toolsFirst ? [...[...tools].reverse(), ...views, ...computer] : [...views, ...tools, ...computer]
}

/**
 * The empty canvas. A phone lists every row of the "+" menu
 * (``dockOpenItems``), views then tools, since its "+" sits in another bar
 * and the list is the quickest thing to tap. Elsewhere the canvas says that
 * no tab is open and points at the strip's "+" (``DockEmptyArrow``).
 */
export function DockLauncher({ items, phone = false, computer = 'this computer' }: {
  items: DockOpenItem[]
  phone?: boolean
  /** The computer's name, for its own group's heading ("On Drive"). */
  computer?: string
}) {
  if (phone) {
    // An iOS grouped list: views, then tools, then the computer's, each a
    // 44pt row with a count and a chevron. The computer's group is named
    // above its card, as on Sessions.
    // In the order the rows came in: tools lead where the caller put them first.
    const order: DockOpenItem['group'][] = items[0]?.group === 'tool' ? ['tool', 'view', 'computer'] : ['view', 'tool', 'computer']
    const groups = order.map((group) => ({ group, rows: items.filter((row) => row.group === group) })).filter(({ rows }) => rows.length > 0)
    const name = (group: DockOpenItem['group']) => (group === 'view' ? 'Views' : group === 'tool' ? 'Tools' : `On ${computer}`)
    return (
      <div data-dock-launcher="phone" className="flex h-full flex-col gap-5 overflow-x-hidden overflow-y-auto px-4 pt-4 pb-4">
        {groups.map(({ group, rows }) => (
          <div key={group} role="group" aria-label={name(group)} className="flex flex-col gap-1.5">
          {group === 'computer' && <p aria-hidden="true" className="px-3 text-xs font-semibold text-(--color-text-muted)">{name(group)}</p>}
          <div className="flex flex-col divide-y divide-(--color-border) overflow-hidden rounded-md bg-(--bg-card)">
            {rows.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={row.run}
                className="flex min-h-11 w-full items-center gap-3 px-3 text-left text-sm text-(--color-text) transition-colors duration-(--motion-instant) active:bg-(--bg-key)"
              >
                <span className="flex-1">{row.label.replace(/…$/, '')}</span>
                {row.count !== undefined && row.count > 0 && (
                  <span className="text-sm tabular-nums text-(--color-text-muted)">{row.count}</span>
                )}
                <ChevronRight size={16} aria-hidden="true" className="text-(--color-text-subtle)" />
              </button>
            ))}
          </div>
          </div>
        ))}
      </div>
    )
  }
  return <DockEmpty itemCount={items.length} />
}

/** "No tab open", with the arrow to "+" and its shortcut, while there is one. */
function DockEmpty({ itemCount }: { itemCount: number }) {
  const shortcut = useShortcutLabel()
  const bodyRef = useRef<HTMLDivElement>(null)
  const messageRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={bodyRef} data-dock-empty="" className="relative grid h-full place-items-center overflow-hidden px-4">
      <div ref={messageRef} className="mt-10 space-y-1 text-center">
        <p className="text-sm font-semibold text-(--color-text)">No tab open</p>
        {itemCount > 0 && (
          <p className="flex items-center justify-center gap-1.5 text-xs text-(--color-text-muted)">
            Open one with +
            {/* Hidden on touch, as menu shortcuts are: no keyboard to press it with. */}
            <Kbd className="pointer-coarse:hidden">{shortcut('newTab')}</Kbd>
          </p>
        )}
      </div>
      <DockEmptyArrow bodyRef={bodyRef} messageRef={messageRef} itemCount={itemCount} />
    </div>
  )
}
