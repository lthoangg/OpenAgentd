/**
 * The toolbars over the two Git tabs, Changes and History: the shared
 * 32px CanvasToolbar with what the list below holds on the left and its
 * actions on the right, Refresh last, at every width.
 */
import type { ReactNode } from 'react'
import { ChevronsDownUp, ChevronsUpDown, RefreshCw } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { RollingNumber } from '@/components/ui/swap'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { useStripSlot } from './phone-bar-slot'
import { CommitSyncBadge } from './CommitDetail'

/** Reloads the changes, the status and the history. */
function RefreshButton({ onRefresh }: { onRefresh: () => void }) {
  return (
    <IconButton label="Refresh Git status" onClick={onRefresh}>
      <RefreshCw aria-hidden="true" />
    </IconButton>
  )
}

/** The actions at the end. On a phone 16px sits between the 28px icons, so each keeps its 44px target. */
function ToolbarActions({ children }: { children: ReactNode }) {
  return <div className="ml-auto flex shrink-0 items-center gap-0.5 select-none phone:gap-4">{children}</div>
}

export interface ChangesToolbarProps {
  changedCount: number
  /** Lines added and removed across every changed file: the rows' counts summed. */
  additions?: number
  deletions?: number
  /** ``null`` when there is nothing to expand. */
  allExpanded: boolean | null
  onToggleExpandAll: () => void
  /** Omitted, no button. */
  onRefresh?: () => void
}

/** ``+N -N`` over all the changes, in the rows' colours, rolling as the agent edits. */
function ChangeTotals({ additions, deletions }: { additions: number; deletions: number }) {
  if (additions === 0 && deletions === 0) return null
  const spoken = [
    additions > 0 && `${additions} ${additions === 1 ? 'line' : 'lines'} added`,
    deletions > 0 && `${deletions} ${deletions === 1 ? 'line' : 'lines'} removed`,
  ].filter(Boolean).join(', ')
  return (
    <span data-change-totals="" className="flex items-center gap-2 font-mono text-xs md:text-meta">
      <span aria-hidden="true" className="flex items-center gap-2">
        {additions > 0 && <span className="inline-flex text-(--color-diff-add-text)">+<RollingNumber text={String(additions)} value={additions} /></span>}
        {deletions > 0 && <span className="inline-flex text-(--color-diff-del-text)">-<RollingNumber text={String(deletions)} value={deletions} /></span>}
      </span>
      <span className="sr-only">{spoken}</span>
    </span>
  )
}

export function ChangesToolbar({ changedCount, additions = 0, deletions = 0, allExpanded, onToggleExpandAll, onRefresh }: ChangesToolbarProps) {
  const slot = useStripSlot()
  // With none, the list below says so, and the tab above is already named Changes.
  const title = changedCount === 0 ? undefined : `${changedCount} changed ${changedCount === 1 ? 'file' : 'files'}`
  return (
    <CanvasToolbar into={slot} title={title} meta={changedCount > 0 && (additions > 0 || deletions > 0) ? <ChangeTotals additions={additions} deletions={deletions} /> : undefined}>
      <ToolbarActions>
        {allExpanded !== null && (
          <IconButton label={allExpanded ? 'Collapse all diffs' : 'Expand all diffs'} onClick={onToggleExpandAll}>
            {allExpanded ? <ChevronsDownUp aria-hidden="true" /> : <ChevronsUpDown aria-hidden="true" />}
          </IconButton>
        )}
        {onRefresh && <RefreshButton onRefresh={onRefresh} />}
      </ToolbarActions>
    </CanvasToolbar>
  )
}

export interface HistoryToolbarProps {
  /** The checked-out branch; ``null`` on a detached HEAD or before the status loads. */
  branch: string | null
  commitsAhead: number | null
  commitsBehind: number | null
  upstream: string | null
  /** Omitted, no button. */
  onRefresh?: () => void
}

export function HistoryToolbar({ branch, commitsAhead, commitsBehind, upstream, onRefresh }: HistoryToolbarProps) {
  const ahead = commitsAhead != null && commitsAhead > 0
  const behind = commitsBehind != null && commitsBehind > 0
  return (
    <CanvasToolbar
      title={branch ?? 'Commits'}
      mono={branch !== null}
      meta={ahead || behind ? (
        <>
          {ahead && <CommitSyncBadge count={commitsAhead} direction="ahead" upstream={upstream} />}
          {behind && <CommitSyncBadge count={commitsBehind} direction="behind" upstream={upstream} />}
        </>
      ) : undefined}
    >
      {onRefresh && (
        <ToolbarActions>
          <RefreshButton onRefresh={onRefresh} />
        </ToolbarActions>
      )}
    </CanvasToolbar>
  )
}
