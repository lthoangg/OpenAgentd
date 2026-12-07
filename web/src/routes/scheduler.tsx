/**
 * /scheduler — kept for deep links (``?task=<id>``); never saved as the
 * route to reopen (``shouldRememberRoute``).
 * The scheduler lives in the chat view now: ask it to open, on the linked
 * task, and hand the URL back to the app.
 */
import { useEffect } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { LoadingSplash } from '@/components/LoadingSplash'
import { useUIStore } from '@/stores/useUIStore'

export function SchedulerPage() {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { task?: unknown }
  const task = typeof search.task === 'string' && search.task !== '' ? search.task : null

  useEffect(() => {
    // The chat view decides when it opens (``serveOverlayRequestWhen``).
    useUIStore.getState().requestSchedulerOpen(task)
    void navigate({ to: '/', replace: true })
  }, [task, navigate])

  return <LoadingSplash label="Opening Automations" message="Opening Automations…" />
}
