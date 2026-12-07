import React, { memo, useCallback, useState } from 'react'
import { Button } from '@/components/ui/button'
import { LongPressButton } from '@/components/ui/long-press-button'
import { Collapsible } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { LazyDiffPreview as DiffPreview } from '../viewers/LazyDiffPreview'
import { listRowSurface } from '@/components/ui/list-row'
import { cn } from '@/lib/utils'
import { CHANGED_FILE_BUTTON_CLASS, ChangedFileLine, DIFF_PEEK_CLASS } from './ChangedFileLine'
import type { ChangedFileInfo, DiffFileSection } from './diff-helpers'
import { LoadError } from '@/components/ui/load-error'
import { DockRowsSkeleton } from './DockSkeleton'

/**
 * Files listed when a commit opens, and per "Show more". Every file row is
 * ~20 DOM nodes, so a commit touching a thousand files froze the panel for
 * a quarter second when it opened; most of those files are never read.
 */
export const COMMIT_FILES_PAGE = 100

export interface CommitDetailProps {
  commitDiff: {
    isLoading: boolean
    isError: boolean
    /** A failed load being retried (Retry waits). */
    isFetching?: boolean
    refetch?: () => Promise<unknown>
  }
  commitChangedFiles: ChangedFileInfo[]
  commitDiffSections: Map<string, DiffFileSection>
  expandedCommitFiles: Set<string>
  setExpandedCommitFiles: React.Dispatch<React.SetStateAction<Set<string>>>
  mobile?: boolean
  setMobileFileActions: React.Dispatch<React.SetStateAction<ChangedFileInfo | null>>
  setDesktopFileActions: React.Dispatch<React.SetStateAction<{ file: ChangedFileInfo; x: number; y: number } | null>>
}

export function CommitSyncBadge({
  count,
  direction,
  upstream,
}: {
  count: number
  direction: 'ahead' | 'behind'
  upstream?: string | null
}) {
  const isAhead = direction === 'ahead'
  const noun = count === 1 ? 'commit' : 'commits'
  const target = upstream || 'origin'
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={cn(
              'rounded-xs bg-(--bg-card) px-1 py-0.5 font-mono text-meta font-semibold leading-none',
              isAhead ? 'text-(--color-diff-add-text)' : 'text-(--color-diff-del-text)',
            )}
          >
            {count}{isAhead ? '↑' : '↓'}
          </span>
        }
      />
      <TooltipContent>{`${count} ${isAhead ? `local ${noun} ahead of ${target}` : `${noun} behind ${target}`}`}</TooltipContent>
    </Tooltip>
  )
}

export function CommitDetail({
  commitDiff,
  commitChangedFiles,
  commitDiffSections,
  expandedCommitFiles,
  setExpandedCommitFiles,
  mobile = false,
  setMobileFileActions,
  setDesktopFileActions,
}: CommitDetailProps) {
  const [shownCount, setShownCount] = useState(COMMIT_FILES_PAGE)
  // Stable, so toggling one file re-renders that file's row alone.
  const toggleFileExpanded = useCallback((path: string) => {
    setExpandedCommitFiles((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [setExpandedCommitFiles])

  if (commitDiff.isLoading) {
    // The card around it insets the content; the rows match the file rows below.
    return <DockRowsSkeleton label="Loading commit changes" rows={3} inset="px-2" className="mt-1.5" />
  }
  if (commitDiff.isError) {
    const refetch = commitDiff.refetch
    if (!refetch) return <LoadError message="Couldn't load commit changes." className="my-2" />
    // The card around it already insets the content.
    return <LoadError message="Couldn't load commit changes." onRetry={() => void refetch()} retrying={commitDiff.isFetching} className="my-2" />
  }

  if (commitChangedFiles.length === 0) {
    return <p className="py-2 text-xs md:text-meta text-(--color-text-subtle)">No files changed in this commit.</p>
  }

  const hidden = commitChangedFiles.length - shownCount
  const nextPage = Math.min(COMMIT_FILES_PAGE, hidden)
  return (
    <>
      <ul className="mt-1.5 divide-y divide-(--color-border-subtle) overflow-hidden rounded-surface border border-(--color-border-subtle) bg-(--bg-page)">
        {commitChangedFiles.slice(0, shownCount).map((changedFile) => (
          <CommitFileRow
            key={changedFile.path}
            changedFile={changedFile}
            expanded={expandedCommitFiles.has(changedFile.path)}
            fileDiff={commitDiffSections.get(changedFile.path)?.diff}
            onToggle={toggleFileExpanded}
            mobile={mobile}
            setMobileFileActions={setMobileFileActions}
            setDesktopFileActions={setDesktopFileActions}
          />
        ))}
      </ul>
      {hidden > 0 && (
        <Button
          size="sm"
          variant="quiet"
          className="mt-1 w-full min-h-9 md:min-h-7"
          onClick={(e) => { e.stopPropagation(); setShownCount((n) => n + COMMIT_FILES_PAGE) }}
        >
          {`Show ${nextPage} more ${nextPage === 1 ? 'file' : 'files'} (${hidden} not shown)`}
        </Button>
      )}
    </>
  )
}

interface CommitFileRowProps {
  changedFile: ChangedFileInfo
  expanded: boolean
  fileDiff: string | undefined
  onToggle: (path: string) => void
  mobile: boolean
  setMobileFileActions: CommitDetailProps['setMobileFileActions']
  setDesktopFileActions: CommitDetailProps['setDesktopFileActions']
}

/** One changed file; memoized so opening one file leaves the others alone. */
const CommitFileRow = memo(function CommitFileRow({
  changedFile,
  expanded,
  fileDiff,
  onToggle,
  mobile,
  setMobileFileActions,
  setDesktopFileActions,
}: CommitFileRowProps) {
  return (
    <li>
      <Tooltip className="w-full">
        <TooltipTrigger
          className="w-full"
          render={
            <LongPressButton
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggle(changedFile.path) }}
              enabled={mobile}
              onLongPress={() => setMobileFileActions(changedFile)}
              onContextMenu={(e) => {
                if (!mobile) {
                  e.preventDefault()
                  setDesktopFileActions({
                    file: changedFile,
                    x: e.clientX,
                    y: e.clientY,
                  })
                }
              }}
              className={cn(CHANGED_FILE_BUTTON_CLASS, 'h-(--spacing-list-row) w-full pr-2 text-(--color-text-2)', listRowSurface())}
              aria-expanded={expanded}
            >
              <ChangedFileLine file={changedFile} expanded={expanded} />
            </LongPressButton>
          }
        />
        <TooltipContent>{changedFile.path}</TooltipContent>
      </Tooltip>
      <Collapsible open={expanded}>
        <div className="border-t border-(--color-border-subtle)">
          {fileDiff ? (
            <div className={DIFF_PEEK_CLASS}>
              <DiffPreview diff={fileDiff} autoScroll={false} />
            </div>
          ) : (
            <p className="px-2 py-2 text-meta text-(--color-text-subtle)">No diff body for this file.</p>
          )}
        </div>
      </Collapsible>
    </li>
  )
})
