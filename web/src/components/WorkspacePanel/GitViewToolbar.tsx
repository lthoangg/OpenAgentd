/**
 * The toolbars over the two Git tabs, Changes and History: the shared
 * 32px CanvasToolbar with what the list below holds on the left and its
 * actions on the right. A phone, which has no pane menu, also gets Refresh.
 */
import type { ReactNode } from 'react'
import { ChevronsDownUp, ChevronsUpDown, RefreshCw } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { CanvasToolbar } from '@/components/ui/toolbar'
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
  /** ``null`` when there is nothing to expand. */
  allExpanded: boolean | null
  onToggleExpandAll: () => void
  /** Omitted, no button (the desktop's pane menu has Refresh). */
  onRefresh?: () => void
}

export function ChangesToolbar({ changedCount, allExpanded, onToggleExpandAll, onRefresh }: ChangesToolbarProps) {
  // With none, the list below says so.
  const title = changedCount === 0 ? 'Changes' : `${changedCount} changed ${changedCount === 1 ? 'file' : 'files'}`
  return (
    <CanvasToolbar title={title}>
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
  /** Omitted, no button (the desktop's pane menu has Refresh). */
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
