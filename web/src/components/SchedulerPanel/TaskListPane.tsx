/**
 * TaskListPane: search and the automations list, shared by the Automations
 * overlay (phone) and the canvas tab. The list ends with the ask-in-chat hint.
 */
import { useState } from 'react'
import { useDebouncedCallback } from '@tanstack/react-pacer'
import { Clock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { LoadError } from '@/components/ui/load-error'
import { SearchBar } from '@/components/ui/search-bar'
import { Skeleton } from '@/components/ui/skeleton'
import type { ScheduledTaskResponse } from '@/api/types'
import { workspaceLabel } from '@/utils/workspace'
import { TaskListItem } from './TaskListItem'
import { useSchedulerChrome } from './chrome'
import { TEXT } from '@/components/ui/panel-tokens'
import { cn } from '@/lib/utils'

/** Automations are made in chat too: the list says so where it ends (gallery page 8). */
export const ASK_IN_CHAT_HINT = 'Or say it in any session: \u201cevery weekday at 9, check the build and tell me if it broke.\u201d The agent sets it up and it shows here.'

export interface TaskListPaneProps {
  tasks: ScheduledTaskResponse[]
  isLoading: boolean
  isError: boolean
  /** Refetch after a failed load; shows a Retry beside the error. */
  onRetry?: () => void
  /** A refetch after a failure is on its way: Retry shows it is working. */
  retrying?: boolean
  selectedTaskId: string | null
  onSelect: (id: string) => void
  onDeleted: (id: string) => void
  /**
   * The empty state's "New" action, for a host with no New of its own in
   * view: opens the create form, or, where the form is already beside the
   * list, moves focus to it. A host whose toolbar has New passes none.
   */
  onCreate?: () => void
  /** Debounce key; distinct per host so two mounted lists never share one. */
  searchKey?: string
  /** The chat's workspace: its automations are listed first. */
  contextWorkspace?: string | null
}

/**
 * Tasks by workspace, each group under its name: the chat's workspace
 * first, then by name. Tasks keep their order within a group.
 */
export function groupTasksByWorkspace(tasks: readonly ScheduledTaskResponse[], contextWorkspace: string | null = null) {
  const groups = new Map<string, ScheduledTaskResponse[]>()
  for (const task of tasks) {
    const key = task.workspace ?? ''
    groups.set(key, [...(groups.get(key) ?? []), task])
  }
  return [...groups.entries()]
    .map(([workspace, items]) => ({ workspace, label: workspace ? workspaceLabel(workspace) : 'No workspace', tasks: items }))
    .sort((a, b) => Number(b.workspace === contextWorkspace) - Number(a.workspace === contextWorkspace) || a.label.localeCompare(b.label))
}

export function TaskListPane({
  tasks,
  isLoading,
  isError,
  onRetry,
  retrying = false,
  selectedTaskId,
  onSelect,
  onDeleted,
  onCreate,
  searchKey = 'scheduler-task-search',
  contextWorkspace = null,
}: TaskListPaneProps) {
  const chrome = useSchedulerChrome()
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const updateDebouncedSearchQuery = useDebouncedCallback(setDebouncedSearchQuery, {
    wait: 150,
    key: searchKey,
  })

  // A query left from before the list emptied searches nothing.
  const searching = tasks.length > 0 && searchQuery !== ''
  const q = debouncedSearchQuery.toLowerCase()
  const filteredTasks = q
    ? tasks.filter((task) => task.name.toLowerCase().includes(q) || (task.workspace ?? '').toLowerCase().includes(q))
    : tasks

  return (
    <>
      {/* Nothing to find in an empty list: the search takes no room until there is. */}
      {tasks.length > 0 && (
        <div
          className={
            chrome === 'dock'
              ? 'border-b border-(--color-border-subtle) px-3 py-2'
              : 'border-b border-(--color-border) bg-(--bg-sidebar) px-4 py-3'
          }
        >
          <SearchBar
            placeholder="Search automations…"
            value={searchQuery}
            onChange={(event) => {
              const nextQuery = event.target.value
              setSearchQuery(nextQuery)
              updateDebouncedSearchQuery(nextQuery)
            }}
          />
        </div>
      )}

      <div className="flex-1 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y">
        {isLoading ? (
          <TaskListSkeleton />
        ) : isError ? (
          <LoadError
            message="Couldn't load automations. Check that OpenAgentd is running, then try again."
            onRetry={onRetry}
            retrying={retrying}
            className="m-3"
          />
        ) : filteredTasks.length === 0 ? (
          <EmptyState
            fill={false}
            className="px-6 py-12"
            icon={Clock}
            title={searching ? 'No automations match your search' : 'No automations yet'}
            body={searching ? undefined : ASK_IN_CHAT_HINT}
            action={!searching && onCreate ? <Button size="sm" onClick={onCreate}>New</Button> : undefined}
          />
        ) : (
          // One group per workspace, its name above its rows, so a row's
          // line need not repeat it.
          groupTasksByWorkspace(filteredTasks, contextWorkspace).map((group, index) => (
            <section key={group.workspace} aria-labelledby={`${searchKey}-group-${index}`} data-automation-group={group.workspace}>
              <h3 id={`${searchKey}-group-${index}`} className={cn('px-4 pt-4 pb-1.5 select-none', TEXT.hint, 'font-semibold')}>
                {group.label} <span className="font-normal tabular-nums">{group.tasks.length}</span>
              </h3>
              <div className="divide-y divide-(--color-border-subtle) border-y border-(--color-border-subtle)">
                {group.tasks.map((task) => (
                  <TaskListItem
                    key={task.id}
                    task={task}
                    isSelected={selectedTaskId === task.id}
                    onSelect={() => onSelect(task.id)}
                    onDeleted={() => onDeleted(task.id)}
                    showWorkspace={false}
                  />
                ))}
              </div>
            </section>
          ))
        )}
        {!isLoading && !isError && filteredTasks.length > 0 && !searchQuery && (
          <p className={cn('px-4 py-4', TEXT.hint)}>{ASK_IN_CHAT_HINT}</p>
        )}
      </div>
    </>
  )
}

/**
 * Rows shaped like a task row (name, schedule line, chips, last run), so the
 * list does not jump when the tasks land. Fades in after `fast`, so a quick
 * load never flashes it.
 */
function TaskListSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading automations"
      className="oa-fade-in-late divide-y divide-(--color-border-subtle) border-b border-(--color-border-subtle)"
    >
      {[0, 1, 2].map((row) => (
        <div key={row} className="space-y-2 px-4 py-3">
          <Skeleton className="h-3 w-2/5" />
          <Skeleton className="h-3 w-1/2" />
          <div className="flex gap-1.5">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-5 w-20" />
          </div>
          <Skeleton className="h-3 w-3/5" />
        </div>
      ))}
    </div>
  )
}
