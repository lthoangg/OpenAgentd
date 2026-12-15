/**
 * The title bar's switch between the Dashboard and the last session opened
 * (desktop and tablet): `Dashboard | <session title>`, the same in both
 * views, and ⌘E (Ctrl+E elsewhere) flips between them. Without a session
 * opened yet the session half is not shown and ⌘E from the Dashboard does
 * nothing. Each view keeps what it had: the chat stays mounted under the
 * Dashboard (routes/cockpit.tsx), the Dashboard remembers its pan.
 *
 * Lazy (with the Dashboard chunk): the chat header loads it through
 * `lazySurface`, so the startup bundle carries only the slot. The chat's
 * header stays mounted, hidden, under the Dashboard, so it passes
 * `shortcut={false}` there and only one ⌘E is bound.
 */
import { useNavigate } from '@tanstack/react-router'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { appShortcut, useShortcuts } from '@/lib/keyboard/hooks'

export function DashboardSwitch({ view, session, shortcut = true }: {
  view: 'dashboard' | 'session'
  /** The session to go back to; null before one was opened. */
  session: { id: string; title: string } | null
  shortcut?: boolean
}) {
  const navigate = useNavigate()
  const go = (to: 'dashboard' | 'session') => {
    if (to === view) return
    if (to === 'dashboard') void navigate({ to: '/dashboard' })
    else if (session) void navigate({ to: '/$sessionId', params: { sessionId: session.id } })
  }
  useShortcuts([appShortcut('dashboardToggle', () => go(view === 'dashboard' ? 'session' : 'dashboard'))], { enabled: shortcut })
  return (
    <SegmentedControl
      label="Dashboard or session"
      size="sm"
      value={view}
      onChange={go}
      className="max-w-72 shrink"
      itemClassName="min-w-0"
      options={[
        { value: 'dashboard', label: 'Dashboard' },
        ...(session ? [{ value: 'session' as const, label: <span className="block max-w-48 truncate">{session.title}</span>, ariaLabel: session.title }] : []),
      ]}
    />
  )
}
