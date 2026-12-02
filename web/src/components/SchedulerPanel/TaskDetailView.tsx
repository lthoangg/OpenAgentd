import { useState, type ReactNode } from 'react'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { Check, Copy, Loader2, MoreHorizontal, Pause, Pencil, Play, Zap } from 'lucide-react'
import type { ScheduledTaskResponse } from '@/api/types'
import { formatRelativeDate, isoToWallClock } from '@/utils/format'
import { workspaceLabel } from '@/utils/workspace'
import { isChatWorkspacePath } from '@/queries/useChatWorkspace'
import { formatScheduleLabel, isCronLabel, lastRunLabel, nextRunLabel, sentenceCase, taskState } from './utils'
import { previewCron } from './cron'
import { Chip } from '@/components/ui/chip'
import { EditTaskForm } from './EditTaskForm'
import { useAgentStore } from '@/stores/useAgentStore'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { usePauseScheduledTaskMutation, useResumeScheduledTaskMutation, useTriggerScheduledTaskMutation } from '@/queries'
import { SchedulerBackButton, useSchedulerFooterSafeArea, useSchedulerPaneHeaderClass } from './chrome'
import { DeleteTaskDialog } from './DeleteTaskDialog'
import { TaskActionsMenu, taskActionsMenuPoint } from './TaskActionsMenu'
import { Callout } from '@/components/ui/callout'
import { PanelSection } from '@/components/ui/panel-section'
import { COMPACT_ROW, ICON_SIZE, ICON_SIZE_INLINE, TEXT } from '@/components/ui/panel-tokens'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { useSimpleDetail } from '@/stores/useDisplayPrefsStore'

export function TaskDetailView({
  task,
  onClose,
  closeMode = 'close',
  hostTitled = false,
}: {
  task: ScheduledTaskResponse
  onClose: () => void
  /**
   * ``back`` shows a leading back arrow, for stacked hosts (the dock) where
   * the detail replaces the list. The overlay has its own × and shows none.
   */
  closeMode?: 'close' | 'back'
  /**
   * The host header already shows the task name and the way back (the phone
   * overlay), so the pane drops its own title.
   */
  hostTitled?: boolean
}) {
  const [editing, setEditing] = useState(false)
  const { copied: copiedPrompt, copy } = useCopyFeedback(2000)
  const [deleteConfirmationOpen, setDeleteConfirmationOpen] = useState(false)
  const [actionsPoint, setActionsPoint] = useState<{ x: number; y: number } | null>(null)
  const currentSessionId = useAgentStore((state) => state.sessionId)
  const headerClass = useSchedulerPaneHeaderClass()
  const footerSafeArea = useSchedulerFooterSafeArea()
  // Phones move Run now / Pause into a bottom bar, within thumb reach.
  const isMobile = useIsMobile()
  // The slug is the agent's schedule tool's name for the task: Full detail only.
  const simple = useSimpleDetail()
  const showSlug = !simple && task.slug !== task.name

  const pauseMutation = usePauseScheduledTaskMutation()
  const resumeMutation = useResumeScheduledTaskMutation()
  const triggerMutation = useTriggerScheduledTaskMutation()

  const triggerTask = () => triggerMutation.mutate(task.slug)
  const togglePaused = () => {
    if (task.status === 'paused') resumeMutation.mutate(task.slug)
    else pauseMutation.mutate(task.slug)
  }
  const handleCopyPrompt = () => copy(task.prompt)

  if (editing) {
    return (
      <EditTaskForm
        task={task}
        onSuccess={() => setEditing(false)}
        onCancel={() => setEditing(false)}
        hostTitled={hostTitled}
      />
    )
  }

  const state = taskState(task)
  // ``failed`` with no next run: its last allowed run failed and it stopped (``taskState``).
  const stoppedByFailure = task.status === 'failed' && !task.next_fire_at
  const nextRun = nextRunLabel(task)
  const cron =
    task.schedule_type === 'cron' && task.cron_expression
      ? previewCron(task.cron_expression, isoToWallClock(new Date().toISOString(), task.timezone))
      : null

  const scheduleLabel = formatScheduleLabel(task)
  // A cron expression with no short description is shown itself, in any detail.
  const showExpression = task.schedule_type === 'cron' && !!task.cron_expression && (!simple || isCronLabel(scheduleLabel))

  const sessionLabel = !task.session_id
    ? 'A new session each time'
    : task.session_id === 'auto'
      ? 'The same session every time'
      : task.session_id === currentSessionId
        ? 'This session'
        : null

  const pausePending = pauseMutation.isPending || resumeMutation.isPending
  const runIcon = triggerMutation.isPending ? <Loader2 size={ICON_SIZE} className="animate-spin" /> : <Zap size={ICON_SIZE} />
  const pauseIcon = pausePending ? (
    <Loader2 size={ICON_SIZE} className="animate-spin" />
  ) : task.status === 'paused' ? (
    <Play size={ICON_SIZE} />
  ) : (
    <Pause size={ICON_SIZE} />
  )
  const pauseLabel = task.status === 'paused' ? 'Resume' : 'Pause'

  return (
    // Keyed by task in the parents: choosing another task fades its detail in.
    <div className="oa-fade-in-fast flex flex-1 flex-col overflow-hidden bg-(--bg-page)">
      {/* Header: Run now and Edit task in words; Pause / Resume and Delete
          task… in the ⋯ menu (Delete last), which ends the row. The overlay's
          own × closes the surface, so the pane has none. */}
      <div className={headerClass}>
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          {closeMode === 'back' && <SchedulerBackButton onClick={onClose} />}
          <div className="min-w-48 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {!hostTitled && (
                <h2 className="truncate text-base font-semibold tracking-tight text-(--color-text)">{task.name}</h2>
              )}
              {showSlug && (
                <Chip mono title="Slug: the name the agent's schedule tool uses">
                  {task.slug}
                </Chip>
              )}
            </div>
            <p className="mt-1 font-mono text-xs text-(--color-text-2)">{scheduleLabel}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isMobile && (
              <Button type="button" size="sm" onClick={triggerTask} disabled={triggerMutation.isPending}>
                {runIcon}
                Run now
              </Button>
            )}
            <Button type="button" size="sm" onClick={() => setEditing(true)}>
              <Pencil size={ICON_SIZE} aria-hidden="true" />
              Edit task
            </Button>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-haspopup="menu"
                    aria-label="More actions"
                    onClick={(event) => setActionsPoint(taskActionsMenuPoint(event.currentTarget))}
                  >
                    {pausePending
                      ? <Loader2 size={ICON_SIZE} className="animate-spin" aria-hidden="true" />
                      : <MoreHorizontal size={ICON_SIZE} aria-hidden="true" />}
                  </Button>
                }
              />
              <TooltipContent>More actions</TooltipContent>
            </Tooltip>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 space-y-8 overflow-x-hidden overflow-y-auto overscroll-contain touch-pan-y px-4 py-5 @xl:px-6 @xl:py-6">
        {/* Status strip */}
        <section aria-label="Status" className="grid grid-cols-2 gap-3 @xl:grid-cols-4">
          <StatTile label="Status">
            <Chip tone={state.tone} spinner={state.spinner}>
              {state.label}
            </Chip>
          </StatTile>
          <StatTile label="Last run" title={task.last_run_at ? formatRelativeDate(task.last_run_at) : undefined}>
            {task.last_run_at ? lastRunLabel(task).replace('Last run ', '') : 'Not yet'}
          </StatTile>
          <StatTile label="Next run" title={task.next_fire_at ? formatRelativeDate(task.next_fire_at) : undefined}>
            {nextRun ? nextRun.replace('Next run ', '') : 'None scheduled'}
          </StatTile>
          <StatTile label="Runs">
            {task.max_runs ? `${task.run_count} of ${task.max_runs}` : task.run_count}
          </StatTile>
        </section>

        <PanelSection title="Runs in" flush>
          <DetailRow label="Workspace" long>
            {!task.workspace ? (
              // A task saved before workspaces were required.
              'Not set'
            ) : isChatWorkspacePath(task.workspace) ? (
              workspaceLabel(task.workspace)
            ) : isMobile ? (
              // No hover on touch: show the whole path instead of a tooltip.
              <span className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-x-1.5">
                <span className="shrink-0">{workspaceLabel(task.workspace)}</span>
                <span className="min-w-0 break-all font-mono text-(--color-text-muted)">{task.workspace}</span>
              </span>
            ) : (
              <Tooltip>
                <TooltipTrigger render={<span>{workspaceLabel(task.workspace)}</span>} />
                <TooltipContent>{task.workspace}</TooltipContent>
              </Tooltip>
            )}
          </DetailRow>
          <DetailRow label="Replies go to" long>
            {sessionLabel ?? (
              <span className="break-all font-mono text-(--color-text-2)">{task.session_id}</span>
            )}
          </DetailRow>
        </PanelSection>

        <PanelSection title="Schedule" flush>
          <DetailRow label="When" long>
            {isCronLabel(scheduleLabel) ? 'Custom schedule' : sentenceCase(scheduleLabel)}
            {cron?.next && <span className="text-(--color-text-muted)"> · next: {cron.next}</span>}
          </DetailRow>
          {showExpression && (
            <DetailRow label="Expression">
              <code className="rounded-xs bg-(--bg-key) px-1.5 py-0.5 font-mono text-xs text-(--color-text)">
                {task.cron_expression}
              </code>
            </DetailRow>
          )}
          {task.schedule_type !== 'every' && <DetailRow label="Time zone">{task.timezone}</DetailRow>}
        </PanelSection>

        <PanelSection
          title="Prompt"
          actions={
            <Button type="button" variant="ghost" size="sm" onClick={handleCopyPrompt} aria-label="Copy prompt">
              {copiedPrompt ? (
                <Check size={ICON_SIZE_INLINE} className="text-(--accent-green-text)" aria-hidden="true" />
              ) : (
                <Copy size={ICON_SIZE_INLINE} aria-hidden="true" />
              )}
              {copiedPrompt ? 'Copied' : 'Copy'}
            </Button>
          }
        >
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-(--color-text)">
            {task.prompt}
          </p>
        </PanelSection>

        <section className="space-y-3">
          <PanelSection title="Dates" flush>
            <DetailRow label="Created">{formatRelativeDate(task.created_at)}</DetailRow>
            <DetailRow label="Updated">{formatRelativeDate(task.updated_at)}</DetailRow>
          </PanelSection>
          {task.last_error && (
            // Its last allowed run failed: it has stopped, and says how to go on.
            <Callout
              tone="error"
              role="status"
              title={stoppedByFailure ? 'Stopped: its last run failed' : 'Last run failed'}
              action={stoppedByFailure ? (
                <Button type="button" size="sm" onClick={triggerTask} disabled={triggerMutation.isPending}>Run again</Button>
              ) : undefined}
            >
              <p className="whitespace-pre-wrap break-words font-mono">{task.last_error}</p>
            </Callout>
          )}
        </section>
      </div>

      {isMobile && (
        <div className={cn('flex shrink-0 gap-2 border-t border-(--color-border-subtle) bg-(--bg-sidebar) px-4 py-3', footerSafeArea)}>
          <Button type="button" className="flex-1" onClick={triggerTask} disabled={triggerMutation.isPending}>
            {runIcon}
            Run now
          </Button>
          <Button type="button" className="flex-1" onClick={togglePaused} disabled={pausePending} aria-label={pauseLabel}>
            {pauseIcon}
            {pauseLabel}
          </Button>
        </div>
      )}

      {actionsPoint && (
        <TaskActionsMenu
          task={task}
          at={actionsPoint}
          onDismiss={() => setActionsPoint(null)}
          // Phones keep Run now and Pause in the bottom bar.
          onTogglePause={isMobile ? undefined : togglePaused}
          pausePending={pausePending}
          onDelete={() => setDeleteConfirmationOpen(true)}
        />
      )}
      <DeleteTaskDialog
        task={task}
        open={deleteConfirmationOpen}
        onOpenChange={setDeleteConfirmationOpen}
        onDeleted={onClose}
      />
    </div>
  )
}

/** `long` values (paths, ids) stack under the label on phones instead of truncating. */
function DetailRow({ label, long = false, children }: { label: string; long?: boolean; children: ReactNode }) {
  return (
    <div
      className={
        long
          ? // COMPACT_ROW geometry, stacked below md (`cn` does not merge, so not layered on it).
            'flex min-h-(--phone-control) flex-col gap-1 px-4 py-2.5 md:flex-row md:items-center md:justify-between md:gap-3'
          : cn(COMPACT_ROW, 'justify-between')
      }
    >
      <span className={cn('shrink-0', TEXT.hint)}>{label}</span>
      <span className={cn('min-w-0', long ? 'max-w-full md:text-right' : 'text-right', TEXT.label)}>{children}</span>
    </div>
  )
}

function StatTile({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="rounded-sm border border-(--color-border) bg-(--bg-card) p-3.5" title={title}>
      <p className={TEXT.hint}>{label}</p>
      <div className="mt-1 text-sm font-semibold text-(--color-text)">{children}</div>
    </div>
  )
}
