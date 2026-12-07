/**
 * /scheduler — kept for deep links (``?task=<id>``); never saved as the
 * route to reopen (``shouldRememberRoute``).
 * The scheduler lives in the chat view now: ask it to open, on the linked
 * task, and hand the URL back to the app.
 */
import { useEffect } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { LoadingSplash } from '@/components/LoadingSplash'
import { useIsMobile } from '@/hooks/use-mobile'
import { useUIStore } from '@/stores/useUIStore'

export function SchedulerPage() {
  const navigate = useNavigate()
  const phone = useIsMobile()
  const search = useSearch({ strict: false }) as { task?: unknown }
  const task = typeof search.task === 'string' && search.task !== '' ? search.task : null

  useEffect(() => {
    const ui = useUIStore.getState()
    ui.requestSchedulerOpen(task)
    // A phone lands on Chats, which never restores a workspace, so the chat
    // view's wait for one would only hold Automations back: open its sheet now.
    if (phone && ui.takeSchedulerOpenRequest() && !useUIStore.getState().schedulerOpen) ui.toggleScheduler()
    void navigate({ to: '/', replace: true })
  }, [task, navigate, phone])

  return <LoadingSplash label="Opening Automations" message="Opening Automations…" />
}
