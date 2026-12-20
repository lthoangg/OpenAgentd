/**
 * RecentRuns: an automation's runs in its detail, newest first, each opening
 * its session in the chat. A task that replies in one session of the user's
 * has no runs of its own: it offers that session instead.
 */
import { useState, type ReactNode } from 'react'
import type { ScheduledTaskResponse, SessionResponse } from '@/api/types'
import { useAutomationRunsQuery } from '@/queries/automation-runs'
import { SessionStatusMark, sessionStateWord, sessionStatus } from '@/components/Sidebar/SessionStatusMark'
import { PanelSection } from '@/components/ui/panel-section'
import { Skeleton } from '@/components/ui/skeleton'
import { listRowSurface } from '@/components/ui/list-row'
import { TEXT } from '@/components/ui/panel-tokens'
import { useCompactRelative } from '@/hooks/useCompactRelative'
import { cn } from '@/lib/utils'

/** Runs shown before "Show all". */
export const RECENT_RUNS_SHOWN = 5

export function RecentRuns({ task, onOpenSession }: { task: ScheduledTaskResponse; onOpenSession: (sessionId: string) => void }) {
  const ownSession = task.session_id && task.session_id !== 'auto' ? task.session_id : null
  const runs = useAutomationRunsQuery(task.workspace, task.name, !ownSession)
  const [showAll, setShowAll] = useState(false)

  if (ownSession) {
    return (
      <PanelSection title="Runs" flush>
        <RowButton onClick={() => onOpenSession(ownSession)}>
          <span className="flex-1 truncate">Its session</span>
          <span className={TEXT.hint}>Every run replies here</span>
        </RowButton>
      </PanelSection>
    )
  }

  const all = runs.data?.pages.flatMap((page) => page.data ?? []) ?? []
  const remaining = runs.data?.pages.at(-1)?.remaining ?? 0
  const total = all.length + remaining
  const shown = showAll ? all : all.slice(0, RECENT_RUNS_SHOWN)
  // Nothing has run yet: the section takes no room (DESIGN.md → Empty things take no room).
  if (!runs.isLoading && all.length === 0) return null

  return (
    <PanelSection title="Recent runs" description="Each opens in the chat." flush>
      {runs.isLoading ? (
        <div role="status" aria-label="Loading runs" className="space-y-2 px-4 py-3">
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-3 w-1/4" />
        </div>
      ) : (
        <ul aria-label={`Runs of ${task.name}`}>
          {shown.map((run) => (
            <li key={run.id}>
              <RunRow run={run} onOpen={() => onOpenSession(run.id)} />
            </li>
          ))}
          {(!showAll && total > shown.length) || runs.hasNextPage ? (
            <li>
              <RowButton
                onClick={() => {
                  setShowAll(true)
                  if (runs.hasNextPage) void runs.fetchNextPage()
                }}
              >
                <span className={cn('flex-1', TEXT.hint)}>{runs.isFetchingNextPage ? 'Loading…' : `Show all ${total}`}</span>
              </RowButton>
            </li>
          ) : null}
        </ul>
      )}
    </PanelSection>
  )
}

function RunRow({ run, onOpen }: { run: SessionResponse; onOpen: () => void }) {
  const status = run.last_error && sessionStatus(run, false) === 'idle' ? 'failed' : sessionStatus(run, false)
  const word = sessionStateWord(status)
  const age = useCompactRelative(run.last_message_at ?? run.created_at)
  return (
    <RowButton onClick={onOpen} label={[run.title || 'Run', word, age].filter(Boolean).join(', ')}>
      <SessionStatusMark status={status} />
      <span className="flex-1 truncate">{run.title || 'Run'}</span>
      <span className={cn('shrink-0 tabular-nums', TEXT.hint)}>{[word?.toLowerCase(), age].filter(Boolean).join(' · ')}</span>
    </RowButton>
  )
}

function RowButton({ onClick, label, children }: { onClick: () => void; label?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className={cn('flex min-h-(--phone-control) w-full min-w-0 items-center gap-2 px-4 py-2 text-left text-sm text-(--color-text) md:min-h-9', listRowSurface(false))}
    >
      {children}
    </button>
  )
}
