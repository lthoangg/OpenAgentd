/**
 * ⌘E (Ctrl+E elsewhere) flips between the Dashboard and the chat it covers
 * (desktop and tablet). The chat is the last session opened or a new-session
 * draft; with neither, ⌘E from the Dashboard does nothing. The sidebar's
 * Dashboard row is the visible way in. Bound once, by the chat view that
 * hosts both (AgentChatView), so only one ⌘E is live.
 */
import { useNavigate } from '@tanstack/react-router'
import { appShortcut, useShortcuts } from '@/lib/keyboard/hooks'

/** The chat under the Dashboard: a session, or a new-session draft in a workspace. */
export type ChatTarget = { sessionId: string } | { draft: string }

export function useDashboardToggle({ view, chat, enabled = true }: {
  view: 'dashboard' | 'session'
  /** Where ⌘E goes back to from the Dashboard; null before a chat was opened. */
  chat: ChatTarget | null
  enabled?: boolean
}): void {
  const navigate = useNavigate()
  const toggle = () => {
    if (view === 'session') void navigate({ to: '/dashboard' })
    else if (chat && 'sessionId' in chat) void navigate({ to: '/$sessionId', params: { sessionId: chat.sessionId } })
    else if (chat) void navigate({ to: '/', search: { workspace: chat.draft } })
  }
  useShortcuts([appShortcut('dashboardToggle', toggle)], { enabled })
}
