/**
 * The History tab: the current branch's commits, newest first, each opening
 * on its changes. The panel owns the queries the commit menus also read
 * (status, history); this view owns what only it reads: the open commit
 * (remembered per workspace in ``useGitPanelStore``) and its diff, the
 * list's scroll place, and the memoized slices the memoized list takes.
 */
// Not compiled, as when this code was part of WorkspacePanel, which the React
// Compiler skipped; compiling it is a change of its own to verify.
'use no memo'
import { useCallback, useMemo, useRef } from 'react'
import { useQuery, type InfiniteData, type UseInfiniteQueryResult } from '@tanstack/react-query'
import type { GitCommit, WorkspaceGitHistoryResponse, WorkspaceStatusResponse } from '@/api/types'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { COMMIT_DIFF_STALE_MS, commitDiffQueryOptions } from '@/queries/workspace-git'
import { DEFAULT_WORKSPACE_STATE, useGitPanelStore, type WorkspaceGitState } from '@/stores/useGitPanelStore'
import { CommitHistorySubPanel, type CommitHistorySubPanelProps } from './CommitHistorySubPanel'
import { type DiffFileSection, collectChangedFiles, collectDiffSections } from './diff-helpers'
import { HistoryToolbar } from './GitViewToolbar'

export function HistoryTabView({
  workspace,
  gitState,
  queriesEnabled,
  mobile,
  gitHistory,
  commits,
  status,
  onRefresh,
  openCommitTab,
  setMobileCommitActions,
  setDesktopCommitActions,
  setMobileFileActions,
  setDesktopFileActions,
}: {
  workspace: string
  /** The workspace's Git view state (the open commit and its open files). */
  gitState: WorkspaceGitState
  /** The panel is open on a Git workspace with this tab on screen. */
  queriesEnabled: boolean
  mobile: boolean
  gitHistory: UseInfiniteQueryResult<InfiniteData<WorkspaceGitHistoryResponse>>
  commits: GitCommit[]
  status: WorkspaceStatusResponse | undefined
  onRefresh: () => void
  openCommitTab: (commit: GitCommit) => void
  setMobileCommitActions: CommitHistorySubPanelProps['setMobileCommitActions']
  setDesktopCommitActions: CommitHistorySubPanelProps['setDesktopCommitActions']
  setMobileFileActions: CommitHistorySubPanelProps['setMobileFileActions']
  setDesktopFileActions: CommitHistorySubPanelProps['setDesktopFileActions']
}) {
  const commitsScrollRef = useRef<HTMLDivElement>(null)
  const rememberScroll = useScrollMemory(`review:${workspace}:commits`, commitsScrollRef)
  const expandedCommitSha = gitState.expandedCommitSha
  const expandedCommitFiles = useMemo(() => new Set(gitState.expandedCommitFiles), [gitState.expandedCommitFiles])

  // Stable setters (read the store at call time) so the memoized list below
  // is not re-rendered by a fresh callback on every dock render.
  const setExpandedCommitSha = useCallback((updater: string | null | ((prev: string | null) => string | null)) => {
    const store = useGitPanelStore.getState()
    const current = (store.workspaces[workspace] || DEFAULT_WORKSPACE_STATE).expandedCommitSha
    store.setExpandedCommitSha(workspace, typeof updater === 'function' ? updater(current) : updater)
  }, [workspace])
  const setExpandedCommitFiles = useCallback((updater: Set<string> | ((prev: Set<string>) => Set<string>)) => {
    const store = useGitPanelStore.getState()
    const current = new Set((store.workspaces[workspace] || DEFAULT_WORKSPACE_STATE).expandedCommitFiles)
    store.setExpandedCommitFiles(workspace, Array.from(typeof updater === 'function' ? updater(current) : updater))
  }, [workspace])

  const commitDiff = useQuery({
    ...commitDiffQueryOptions(workspace, expandedCommitSha ?? ''),
    enabled: queriesEnabled && expandedCommitSha !== null,
    staleTime: COMMIT_DIFF_STALE_MS,
  })
  const commitDiffText = commitDiff.data?.diff

  // React Query hands back a new result object every render; the list gets
  // memoized slices of the fields it reads so ``memo`` can skip it.
  // ``isFetching`` matters only to a failed load's Retry; reading it always
  // would re-render the rows on every background refetch.
  const { isLoading: historyLoading, isError: historyError, isFetchingNextPage, hasNextPage, fetchNextPage, refetch: refetchHistory, data: historyData } = gitHistory
  const historyFetching = historyError && gitHistory.isFetching
  const historyView = useMemo(
    () => ({ isLoading: historyLoading, isError: historyError, isFetching: historyFetching, isFetchingNextPage, hasNextPage, fetchNextPage, refetch: refetchHistory, data: historyData }),
    [historyLoading, historyError, historyFetching, isFetchingNextPage, hasNextPage, fetchNextPage, refetchHistory, historyData],
  )
  const commitDiffRetrying = commitDiff.isError && commitDiff.isFetching
  const commitDiffView = useMemo(
    () => ({ isLoading: commitDiff.isLoading, isError: commitDiff.isError, isFetching: commitDiffRetrying, refetch: commitDiff.refetch }),
    [commitDiff.isLoading, commitDiff.isError, commitDiffRetrying, commitDiff.refetch],
  )
  const commitChangedFiles = useMemo(() => {
    if (!commitDiffText) return []
    return collectChangedFiles({ workspace, is_git_repo: true, diff: commitDiffText })
  }, [commitDiffText, workspace])
  const commitDiffSections = useMemo(() => {
    if (!commitDiffText) return new Map<string, DiffFileSection>()
    return collectDiffSections({ workspace, is_git_repo: true, diff: commitDiffText })
  }, [commitDiffText, workspace])

  return (
    <div className="flex h-full min-h-0 flex-col">
      {status?.is_git_repo && (
        <HistoryToolbar
          branch={status.branch ?? null}
          commitsAhead={status.commits_ahead ?? null}
          commitsBehind={status.commits_behind ?? null}
          upstream={status.upstream ?? null}
          // A phone has no pane menu to hold it.
          onRefresh={mobile ? onRefresh : undefined}
        />
      )}
      <div
        ref={rememberScroll}
        role="region"
        aria-label="History"
        // Vertical only: ``overflow: auto`` lets one over-wide row pan the
        // whole list sideways.
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto touch-pan-y"
      >
        <CommitHistorySubPanel
          workspace={workspace}
          gitHistory={historyView}
          commits={commits}
          expandedCommitSha={expandedCommitSha}
          setExpandedCommitSha={setExpandedCommitSha}
          expandedCommitFiles={expandedCommitFiles}
          setExpandedCommitFiles={setExpandedCommitFiles}
          commitDiff={commitDiffView}
          commitChangedFiles={commitChangedFiles}
          commitDiffSections={commitDiffSections}
          commitsScrollRef={commitsScrollRef}
          openCommitTab={openCommitTab}
          mobile={mobile}
          setMobileCommitActions={setMobileCommitActions}
          setDesktopCommitActions={setDesktopCommitActions}
          setMobileFileActions={setMobileFileActions}
          setDesktopFileActions={setDesktopFileActions}
        />
      </div>
    </div>
  )
}
