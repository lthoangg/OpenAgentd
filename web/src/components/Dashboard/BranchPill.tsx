/**
 * A repository + branch on the Dashboard: the branch, whether it is a
 * worktree, uncommitted work, commits ahead or behind its upstream, how many
 * sessions point to it, and "2 editing" when two of them changed files in
 * their current turn (their edits can collide). A click selects it: its
 * sessions and curves stay lit and the rest dim, until it is clicked again,
 * empty space is clicked or Escape is pressed (DashboardView). Its menu, on
 * the muted ⋯ at the row's end (or Shift+F10), shows the changes, opens a
 * terminal there, or narrows the Dashboard to it; a phone (`touch`) has no
 * menu.
 */
import { useRef, useState } from 'react'
import { GitBranch, MoreHorizontal } from 'lucide-react'
import { MiddleCut } from '@/components/ui/text/middle-cut'
import { ContextMenu } from '@/components/ui/menu/context-menu'
import { MenuAction } from '@/components/ui/menu/menu-action'
import { cn } from '@/lib/utils'
import type { DashboardActions } from './actions'
import { pillTags } from './layout'
import { nodeLabel, type DashboardNode } from './model'

/** Cards, rows and buttons sink a little while pressed (none under Reduce motion). */
export const PRESS = 'transition-[color,background-color,opacity,scale] duration-(--motion-instant) motion-safe:active:scale-[0.98]'

export function BranchPill({
  node,
  filtered,
  onFilter,
  selected = false,
  onSelect,
  highlighted,
  dimmed,
  onHover,
  actions,
  touch = false,
  plain = false,
}: {
  node: DashboardNode
  /** The Dashboard shows only this node now. */
  filtered: boolean
  onFilter: (key: string | null) => void
  /** Its sessions are lit and the rest dimmed. */
  selected?: boolean
  onSelect?: (key: string | null) => void
  highlighted?: boolean
  dimmed?: boolean
  onHover?: (key: string | null) => void
  actions: DashboardActions
  /** A phone: no ⋯ menu. */
  touch?: boolean
  /** Heads the sessions under it (DashboardCards): no frame of its own. */
  plain?: boolean
}) {
  const first = node.sessions[0]?.id
  const needsYou = node.sessions.some((s) => s.state === 'needs_input')
  const working = node.sessions.some((s) => s.state === 'working')
  const label = nodeLabel(node)
  const moreRef = useRef<HTMLButtonElement>(null)
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null)
  const openMenu = () => {
    const box = moreRef.current?.getBoundingClientRect()
    setMenuAt({ x: box ? box.left : 0, y: box ? box.bottom + 4 : 0 })
  }
  const close = () => setMenuAt(null)
  return (
    <div
      data-dashboard-node={node.key}
      data-selected={selected || undefined}
      className={cn(
        'flex min-w-0 items-center rounded-md border font-mono text-xs text-(--color-text) transition-[opacity,border-color] duration-(--motion-fast) phone:h-10 phone:text-subhead',
        plain ? 'h-8 bg-transparent' : 'h-9 bg-(--bg-card)',
        selected ? 'border-(--color-text)' : plain ? 'border-transparent' : needsYou ? 'border-(--accent-orange-text)/55' : highlighted ? 'border-(--color-border-strong)' : 'border-(--color-border-subtle)',
        dimmed && 'opacity-55',
      )}
      // A mouse lights its sessions; a tap selects instead.
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') onHover?.(node.key) }}
      onPointerLeave={() => onHover?.(null)}
      onKeyDown={(event) => {
        if (event.key === 'F10' && event.shiftKey) {
          event.preventDefault()
          openMenu()
        }
      }}
    >
      <button
        type="button"
        aria-label={`${[node.repositoryName, label].filter(Boolean).join(', ')}: ${node.sessions.length} ${node.sessions.length === 1 ? 'session' : 'sessions'}`}
        aria-pressed={selected}
        onClick={() => onSelect?.(selected ? null : node.key)}
        className={cn('flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pl-3 pr-1 text-left', touch && 'pr-3', PRESS)}
      >
        {!node.chat && node.branch && <GitBranch aria-hidden="true" className="size-4 shrink-0" />}
        <MiddleCut text={label} className={cn('min-w-[4.5em] flex-1', !node.branch && 'text-(--color-text-muted)')} />
        {pillTags(node).map((tag) => (
          <span key={tag.text} className={cn('shrink-0 rounded-xs px-2 font-sans text-meta', tag.warn ? 'bg-(--color-warning-subtle) text-(--accent-orange-text)' : 'bg-(--bg-key) text-(--color-text-muted)')}>{tag.text}</span>
        ))}
        <span className={cn('inline-grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-full bg-(--bg-key) px-1 text-meta tabular-nums', working ? 'text-(--color-text)' : 'text-(--color-text-muted)')}>{node.sessions.length}</span>
      </button>
      {!touch && <button
        ref={moreRef}
        type="button"
        aria-label={`More for ${node.repositoryName}, ${label}`}
        aria-haspopup="menu"
        aria-expanded={menuAt !== null}
        onClick={openMenu}
        className={cn('mr-1 ml-1 grid size-6 shrink-0 place-items-center rounded-md text-(--color-text-muted) hover:bg-(--color-fill-hover) hover:text-(--color-text)', PRESS)}
      >
        <MoreHorizontal aria-hidden="true" className="size-4" />
      </button>}
      {menuAt && (
        <ContextMenu at={menuAt} label={`${node.repositoryName}, ${label}`} onDismiss={close} className="min-w-44">
          {!node.chat && node.branch !== null && first && <MenuAction onDismiss={close} onSelect={() => actions.showChanges(first)}>Show changes</MenuAction>}
          {!node.chat && first && <MenuAction onDismiss={close} onSelect={() => actions.openTerminal(first)}>Open a terminal here</MenuAction>}
          <MenuAction onDismiss={close} onSelect={() => onFilter(filtered ? null : node.key)}>{filtered ? 'Show everything' : 'Only this branch'}</MenuAction>
        </ContextMenu>
      )}
    </div>
  )
}
