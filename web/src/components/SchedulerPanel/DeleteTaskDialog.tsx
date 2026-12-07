/**
 * The confirmation before a scheduled task is deleted, shared by the task
 * list's row menu and the task's own detail header. The shared ConfirmDialog:
 * no ×, Cancel dismisses, and Delete shows it is working until the server
 * answers. A refused delete says so in a toast.
 */
import type { ScheduledTaskResponse } from '@/api/types'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { pushFailureToast } from '@/lib/failure-toast'
import { useDeleteScheduledTaskMutation } from '@/queries'

export function DeleteTaskDialog({
  task,
  open,
  onOpenChange,
  onDeleted,
}: {
  task: ScheduledTaskResponse
  open: boolean
  onOpenChange: (open: boolean) => void
  /** After the task is gone: the host leaves the pane that showed it. */
  onDeleted: () => void
}) {
  const deleteMutation = useDeleteScheduledTaskMutation()
  const deleteTask = async () => {
    try {
      await deleteMutation.mutateAsync(task.slug)
    } catch (err) {
      pushFailureToast("Couldn't delete the automation", err)
      return
    }
    onDeleted()
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Delete this automation?"
      description={<>&ldquo;{task.name}&rdquo; will be permanently deleted. This can&apos;t be undone.</>}
      confirmLabel="Delete automation"
      onConfirm={deleteTask}
    />
  )
}
