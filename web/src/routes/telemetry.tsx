/**
 * /telemetry — kept for deep links (``?days=30&traceId=…&session=…``).
 * Usage opens as a canvas tab (the overlay without a workspace): ask for it with the requested view and hand the
 * URL back to the workspace. Never saved as the route to reopen
 * (``shouldRememberRoute``).
 */
import { useEffect } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { LoadingSplash } from '@/components/LoadingSplash'
import { useIsMobile } from '@/hooks/use-mobile'
import { isTelemetryRange, openTelemetry } from '@/stores/useTelemetryStore'
import { useUIStore } from '@/stores/useUIStore'

export function TelemetryPage() {
  const navigate = useNavigate()
  const phone = useIsMobile()
  const search = useSearch({ strict: false }) as { days?: unknown; traceId?: unknown; session?: unknown }
  const days = isTelemetryRange(search.days) ? search.days : undefined
  const traceId = typeof search.traceId === 'string' && search.traceId !== '' ? search.traceId : undefined
  const session = typeof search.session === 'string' && search.session !== '' ? search.session : undefined

  useEffect(() => {
    openTelemetry({ days, traceId, session })
    // A phone lands on Chats, which never restores a workspace, so the chat
    // view's wait for one would only hold Usage back: open its sheet now.
    if (phone && useUIStore.getState().takeUsageOpenRequest()) useUIStore.getState().openTelemetry()
    void navigate({ to: '/', replace: true })
  }, [days, traceId, session, navigate, phone])

  return <LoadingSplash label="Opening Usage" message="Opening Usage…" />
}
