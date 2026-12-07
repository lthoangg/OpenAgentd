/**
 * DiffTabView — one working-tree file's diff as a full-height dock tab.
 *
 * Reads the same per-file diff query as the file's expanded row in the
 * Changes list, and the shared changed-paths list for its counts, so both
 * follow the agent's writes through the normal invalidation path. The inline
 * peek in the Changes list keeps its capped height; this is the "give it the
 * whole dock" view. Reloading by hand is the pane menu's Refresh; a phone,
 * which has no pane menu, keeps a Refresh button at the end of the toolbar.
 *
 * On desktop, Side by side lays the old file beside the new one. The choice
 * is kept for every diff tab; while the panel is narrower than two readable
 * columns the diff stays unified (and says so on the toggle).
 */
import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Columns2, ExternalLink, FileDiff, RefreshCw, Search, WrapText } from 'lucide-react'
import { EmptyState } from '@/components/ui/empty-state'
import { IconButton } from '@/components/ui/icon-button'
import { CanvasToolbar } from '@/components/ui/toolbar'
import { useElementWidthSelect } from '@/hooks/use-element-width'
import { useIsPhone } from '@/hooks/use-is-phone'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useDisplayPrefsStore } from '@/stores/useDisplayPrefsStore'
import { DiffPreview } from '../viewers/DiffPreview'
import { WORKSPACE_DIFF_STALE_MS, workspaceChangesQueryOptions, workspaceFileDiffQueryOptions } from '@/queries/workspace-git'
import { changedFilesFromResponse, fileDiffBody } from './diff-helpers'
import { ChangeCounts } from './ChangeCounts'
import { LoadError } from '@/components/ui/load-error'
import { DiffSkeleton } from './DiffSkeleton'

export interface DiffTabViewProps {
  workspace: string
  path: string
  onOpenFile?: (path: string) => void
  /** A phone has no pane menu, so the toolbar keeps Refresh. */
  mobile?: boolean
}

/** Two columns of about 45 characters each, plus their line numbers. */
const SPLIT_MIN_WIDTH = 640
const wideEnoughForSplit = (width: number) => width >= SPLIT_MIN_WIDTH

export function DiffTabView({ workspace, path, onOpenFile, mobile = false }: DiffTabViewProps) {
  const changes = useQuery({ ...workspaceChangesQueryOptions(workspace), staleTime: WORKSPACE_DIFF_STALE_MS })
  const diff = useQuery({ ...workspaceFileDiffQueryOptions(workspace, path), staleTime: WORKSPACE_DIFF_STALE_MS })
  const scrollRef = useScrollMemory(`diff:${workspace}:${path}`)
  const changed = useMemo(
    () => changedFilesFromResponse(changes.data).find((file) => file.path === path) ?? null,
    [changes.data, path],
  )
  const fileDiff = useMemo(() => fileDiffBody(diff.data, path), [diff.data, path])
  const canOpen = onOpenFile && changed?.status !== 'D'
  // A phone keeps lines whole and scrolls sideways, a desktop wraps them; the
  // toggle flips either default for this tab.
  const isPhone = useIsPhone()
  const [wrapChoice, setWrapChoice] = useState<boolean | null>(null)
  const wrap = wrapChoice ?? !isPhone
  const rootRef = useRef<HTMLDivElement>(null)
  const wide = useElementWidthSelect(rootRef, wideEnoughForSplit)
  const diffLayout = useDisplayPrefsStore((s) => s.diffLayout)
  const setDiffLayout = useDisplayPrefsStore((s) => s.setDiffLayout)
  const splitChosen = !isPhone && diffLayout === 'split'
  const split = splitChosen && wide
  const splitNote = splitChosen && !wide ? 'Shown unified until the panel is wider' : undefined
  // Find in diff: the toolbar button (a phone has no ⌘F) opens the bar.
  const [findRequest, setFindRequest] = useState(0)
  const refresh = () => {
    void diff.refetch()
    void changes.refetch()
  }

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <CanvasToolbar
        title={path}
        mono
        meta={changed && <ChangeCounts file={changed} />}
        actions={
          <>
            {!isPhone && (
              <IconButton
                label="Side by side"
                pressed={splitChosen}
                aria-description={splitNote}
                onClick={() => setDiffLayout(splitChosen ? 'unified' : 'split')}
              >
                <Columns2 aria-hidden="true" />
              </IconButton>
            )}
            {!split && (
              <IconButton label="Wrap lines" pressed={wrap} onClick={() => setWrapChoice(!wrap)}>
                <WrapText aria-hidden="true" />
              </IconButton>
            )}
            {canOpen && (
              <IconButton label={`Open ${path}`} onClick={() => onOpenFile(path)}>
                <ExternalLink aria-hidden="true" />
              </IconButton>
            )}
            {fileDiff && (
              <IconButton label="Find in diff" aria-keyshortcuts="Meta+F" onClick={() => setFindRequest((n) => n + 1)}>
                <Search aria-hidden="true" />
              </IconButton>
            )}
            {mobile && (
              <IconButton label="Refresh diff" onClick={refresh}>
                <RefreshCw aria-hidden="true" />
              </IconButton>
            )}
          </>
        }
      />
      {/* Focusable, so ⌘F reaches the diff's Find bar after a click in it. */}
      <div ref={scrollRef} tabIndex={-1} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto touch-pan-y outline-none">
        {diff.isLoading ? (
          <DiffSkeleton />
        ) : diff.isError ? (
          <LoadError message="Couldn't load the diff." onRetry={() => void diff.refetch()} retrying={diff.isFetching} className="m-3" />
        ) : fileDiff ? (
          <>
            {diff.data?.truncated && (
              <p className="border-b border-(--color-border-subtle) bg-(--color-warning-subtle) px-3 py-1.5 text-xs text-(--accent-orange-text)">
                This diff is too large to show in full.
              </p>
            )}
            <DiffPreview diff={fileDiff} wrap={wrap} layout={split ? 'split' : 'unified'} findable findRequest={findRequest} />
          </>
        ) : (
          <EmptyState
            icon={FileDiff}
            title={changed ? 'No diff body for this file' : 'No uncommitted changes in this file'}
            body={changed ? undefined : 'It matches the last commit.'}
          />
        )}
      </div>
    </div>
  )
}
