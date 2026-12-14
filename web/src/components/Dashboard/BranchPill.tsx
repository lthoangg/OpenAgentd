/**
 * A repository + branch on the Dashboard: the branch, whether it is a
 * worktree, uncommitted work, commits ahead or behind its upstream, how many
 * sessions point to it, and "2 editing" when two of them changed files in
 * their current turn (their edits can collide). Its menu shows the changes,
 * opens a terminal there, or narrows the Dashboard to it.
 */
import type { CSSProperties } from 'react'
import { GitBranch } from 'lucide-react'
import { Dropdown, DropdownItem } from '@/components/ui/menu/dropdown'
import { cn } from '@/lib/utils'
import type { DashboardActions } from './actions'
import type { DashboardNode } from './model'

function Tag({ children, warn = false }: { children: string; warn?: boolean }) {
  return <span className={cn('shrink-0 rounded-xs px-1.5 font-sans text-meta', warn ? 'bg-(--color-warning-subtle) text-(--accent-orange-text)' : 'bg-(--bg-key) text-(--color-text-muted)')}>{children}</span>
}

export function nodeLabel(node: DashboardNode): string {
  if (node.chat) return 'Chat'
  return node.branch ?? (node.worktree ? 'detached' : 'no branch')
}

export function BranchPill({
  node,
  filtered,
  onFilter,
  highlighted,
  dimmed,
  onHover,
  actions,
  className,
  style,
}: {
  node: DashboardNode
  /** The Dashboard shows only this node now. */
  filtered: boolean
  onFilter: (key: string | null) => void
  highlighted?: boolean
  dimmed?: boolean
  onHover?: (key: string | null) => void
  actions: DashboardActions
  className?: string
  style?: CSSProperties
}) {
  const first = node.sessions[0]?.id
  const needsYou = node.sessions.some((s) => s.state === 'needs_input')
  const working = node.sessions.some((s) => s.state === 'working')
  const label = nodeLabel(node)
  return (
    <div
      data-dashboard-node={node.key}
      className={cn('min-w-0', className)}
      style={style}
      onPointerEnter={() => onHover?.(node.key)}
      onPointerLeave={() => onHover?.(null)}
    >
      <Dropdown
        // `!`: the trigger's own bg-(--bg-key) sorts after bg-(--bg-card) and
        // tailwind-merge keeps both, so the card tone needs the override.
        aria-label={`${node.repositoryName}, ${label}: ${node.sessions.length} ${node.sessions.length === 1 ? 'session' : 'sessions'}`}
        className={cn(
          'h-9 w-full rounded-md border bg-(--bg-card)! font-mono text-xs text-(--color-text-2) transition-[opacity,border-color] duration-(--motion-fast)',
          needsYou ? 'border-(--accent-orange-text)/55' : highlighted ? 'border-(--color-border-strong)' : 'border-(--color-border-subtle)',
          dimmed && 'opacity-55',
        )}
        trigger={(
          <>
            {!node.chat && node.branch && <GitBranch aria-hidden="true" className="size-3 shrink-0" />}
            <span className={cn('min-w-[4.5em] flex-1 truncate text-left', !node.branch && 'text-(--color-text-muted)')}>{label}</span>
            {node.editing >= 2 && <Tag warn>{`${node.editing} editing`}</Tag>}
            {node.worktree && <Tag>worktree</Tag>}
            {node.dirty && <Tag warn>uncommitted</Tag>}
            {node.ahead > 0 && <Tag>{`↑${node.ahead}`}</Tag>}
            {node.behind > 0 && <Tag>{`↓${node.behind}`}</Tag>}
            <span className={cn('inline-grid h-4.5 min-w-4.5 shrink-0 place-items-center rounded-full bg-(--bg-key) px-1 text-meta tabular-nums', working ? 'text-(--color-text)' : 'text-(--color-text-muted)')}>{node.sessions.length}</span>
          </>
        )}
      >
        {!node.chat && node.branch !== null && first && <DropdownItem onSelect={() => actions.showChanges(first)}>Show changes</DropdownItem>}
        {!node.chat && first && <DropdownItem onSelect={() => actions.openTerminal(first)}>Open a terminal here</DropdownItem>}
        <DropdownItem onSelect={() => onFilter(filtered ? null : node.key)}>{filtered ? 'Show everything' : 'Only this branch'}</DropdownItem>
      </Dropdown>
    </div>
  )
}
