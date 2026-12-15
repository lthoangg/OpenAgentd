/**
 * The title bar's switch between the Dashboard and the chat it covers
 * (desktop and tablet): `Dashboard | Session`, the same in both views, and
 * ⌘E (Ctrl+E elsewhere) flips between them. The chat is the last session
 * opened or a new-session draft; with neither the Session half is not shown
 * and ⌘E from the Dashboard does nothing. Each view keeps what it had: the
 * chat stays mounted under the Dashboard (routes/cockpit.tsx), the Dashboard
 * remembers its pan.
 *
 * Lazy (with the Dashboard chunk): the chat header loads it through
 * `lazySurface`, so the startup bundle carries only the slot. The chat's
 * header stays mounted, hidden, under the Dashboard, so it passes
 * `shortcut={false}` there and only one ⌘E is bound.
 */
import { useNavigate } from '@tanstack/react-router'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { appShortcut, useShortcuts } from '@/lib/keyboard/hooks'

/** The chat under the Dashboard: a session, or a new-session draft in a workspace. */
export type ChatTarget = { sessionId: string } | { draft: string }

export function DashboardSwitch({ view, chat, shortcut = true }: {
  view: 'dashboard' | 'session'
  /** Where Session goes back to; null before a chat was opened. */
  chat: ChatTarget | null
  shortcut?: boolean
}) {
  const navigate = useNavigate()
  const go = (to: 'dashboard' | 'session') => {
    if (to === view) return
    if (to === 'dashboard') void navigate({ to: '/dashboard' })
    else if (chat && 'sessionId' in chat) void navigate({ to: '/$sessionId', params: { sessionId: chat.sessionId } })
    else if (chat) void navigate({ to: '/', search: { workspace: chat.draft } })
  }
  useShortcuts([appShortcut('dashboardToggle', () => go(view === 'dashboard' ? 'session' : 'dashboard'))], { enabled: shortcut })
  return (
    <SegmentedControl
      label="Dashboard or session"
      size="sm"
      value={view}
      onChange={go}
      options={[
        { value: 'dashboard', label: 'Dashboard' },
        ...(chat ? [{ value: 'session' as const, label: 'Session' }] : []),
      ]}
    />
  )
}
