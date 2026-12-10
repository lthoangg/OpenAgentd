/**
 * The palette's Pin session / Unpin session for the session on show: the
 * same toggle as the sidebar row's Pin, named after what it will do.
 *
 * Pure so its rules are testable; ``usePalettePinCommand`` feeds it the
 * session's row and the toggle.
 */
import type { SessionResponse } from '@/api/types'
import type { Command } from '../CommandPalette'

export const PIN_SESSION_COMMAND_ID = 'pin-session'

type PinnableSession = Pick<SessionResponse, 'id' | 'pinned_at' | 'parent_session_id'>

/** No command for a draft, an unknown row, or a subagent (pinned with its parent). */
export function buildPinCommand(session: PinnableSession | null, toggle: (id: string, pinned: boolean) => void): Command[] {
  if (!session || session.parent_session_id) return []
  const pinned = Boolean(session.pinned_at)
  return [{
    id: PIN_SESSION_COMMAND_ID,
    group: 'Session',
    label: pinned ? 'Unpin session' : 'Pin session',
    description: pinned ? 'Take this session out of Pinned' : 'Keep this session in Pinned at the top of the sidebar',
    keywords: 'pin unpin favorite favourite star keep top sidebar',
    action: () => toggle(session.id, !pinned),
  }]
}
