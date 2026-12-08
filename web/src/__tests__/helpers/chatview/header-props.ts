/** Props for an `AgentChatHeader` on desktop in a session, with `overrides` on top. */
import type { ComponentProps } from 'react'
import type { AgentChatHeader } from '@/components/AgentChatView/AgentChatHeader'

export function headerProps(overrides: Partial<ComponentProps<typeof AgentChatHeader>> = {}): ComponentProps<typeof AgentChatHeader> {
  return {
    dragHandlers: {},
    isMacOverlay: false,
    isMobile: false,
    workspace: '/Users/name/Workspace A',
    sessionTitle: 'Fix updater restart',
    onSidebarToggle: () => undefined,
    sessionId: 'session-1',
    workspacePanel: null,
    onWorkspaceFiles: () => undefined,
    ...overrides,
  }
}
