/**
 * The Changes tab: the working tree's changed files, each with its diff
 * folded under it. The panel owns the queries other tabs also read (files,
 * changes); this view owns the expanded rows (remembered per workspace in
 * ``useGitPanelStore``), the list's scroll place, and the memoized slices of
 * the query results the memoized list takes.
 */
// Not compiled, as when this code was part of WorkspacePanel, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
import { useCallback, useMemo, useRef } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { CodingWorkspaceFilesResponse, WorkspaceChangesResponse } from '@/api/types'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useGitPanelStore, type WorkspaceGitState } from '@/stores/useGitPanelStore'
import type { ChangedFileInfo } from './diff-helpers'
import { handleViewerScrollKey } from '../viewers/viewerScrollKeys'
import { GitReviewSubPanel, type GitReviewSubPanelProps } from './GitReviewSubPanel'
import { ChangesToolbar } from './GitViewToolbar'

export function ChangesTabView({
  workspace,
  gitState,
  mobile,
  changes,
  files,
  changedFiles,
  selectedFilePath,
  onRefresh,
  onFileActions,
}: {
  workspace: string
  /** The workspace's Git view state (expanded rows). */
  gitState: WorkspaceGitState
  mobile: boolean
  changes: UseQueryResult<WorkspaceChangesResponse>
  files: UseQueryResult<CodingWorkspaceFilesResponse>
  changedFiles: ChangedFileInfo[]
  selectedFilePath: string | null
  onRefresh: () => void
  onFileActions: GitReviewSubPanelProps['onFileActions']
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const rememberScroll = useScrollMemory(`review:${workspace}:changes`, scrollRef)
  const expandedDiffs = useMemo(() => new Set(gitState.expandedDiffs), [gitState.expandedDiffs])

  // React Query hands back a new result object every render; the list gets
  // memoized slices of the fields it reads so ``memo`` can skip it.
  // ``isFetching`` matters only to a failed list's Retry; reading it always
  // would re-render the rows on every background refetch.
  const changesRetrying = changes.isError && changes.isFetching
  const changesView = useMemo(
    () => ({ isLoading: changes.isLoading, isError: changes.isError, isFetching: changesRetrying, refetch: changes.refetch, data: changes.data }),
    [changes.isLoading, changes.isError, changesRetrying, changes.refetch, changes.data],
  )
  const filesView = useMemo(() => ({ isLoading: files.isLoading, data: files.data }), [files.isLoading, files.data])

  const toggleDiffExpanded = useCallback((path: string) => {
    useGitPanelStore.getState().toggleDiffExpanded(workspace, path)
  }, [workspace])
  const allExpanded = changedFiles.length > 0 && changedFiles.every((f) => expandedDiffs.has(f.path))
  const toggleExpandAll = () => {
    useGitPanelStore.getState().setExpandedDiffs(workspace, allExpanded ? [] : changedFiles.map((f) => f.path))
  }
  const totals = useMemo(() => changedFiles.reduce(
    (sum, f) => ({ additions: sum.additions + f.additions, deletions: sum.deletions + f.deletions }),
    { additions: 0, deletions: 0 },
  ), [changedFiles])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {changes.data?.is_git_repo && (
        <ChangesToolbar
          changedCount={changedFiles.length}
          additions={totals.additions}
          deletions={totals.deletions}
          allExpanded={changedFiles.length > 0 ? allExpanded : null}
          onToggleExpandAll={toggleExpandAll}
          onRefresh={onRefresh}
        />
      )}
      <div
        ref={rememberScroll}
        role="region"
        aria-label="Changes"
        // Vertical only: ``overflow: auto`` lets one over-wide row pan the
        // whole list sideways.
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto touch-pan-y"
        tabIndex={-1}
        data-scroll-view=""
        onKeyDown={handleViewerScrollKey}
      >
        <GitReviewSubPanel
          workspace={workspace}
          changedFiles={changedFiles}
          changes={changesView}
          files={filesView}
          selectedFilePath={selectedFilePath}
          expandedDiffs={expandedDiffs}
          toggleDiffExpanded={toggleDiffExpanded}
          mobile={mobile}
          onFileActions={onFileActions}
        />
      </div>
    </div>
  )
}
