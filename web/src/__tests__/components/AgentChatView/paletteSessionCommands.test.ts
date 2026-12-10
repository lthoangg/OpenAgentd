/**
 * The palette's Pin session / Unpin session: named after what it will do,
 * and absent where the sidebar has no Pin either.
 */
import { describe, expect, it, mock } from 'bun:test'

import { buildPinCommand } from '@/components/AgentChatView/paletteSessionCommands'

describe('buildPinCommand', () => {
  it('offers Pin session for an unpinned session and pins it', () => {
    const toggle = mock(() => {})
    const [command] = buildPinCommand({ id: 's1', pinned_at: null, parent_session_id: null }, toggle)
    expect(command.label).toBe('Pin session')
    command.action()
    expect(toggle).toHaveBeenCalledWith('s1', true)
  })

  it('offers Unpin session for a pinned session and unpins it', () => {
    const toggle = mock(() => {})
    const [command] = buildPinCommand({ id: 's1', pinned_at: '2026-12-10T00:00:00Z', parent_session_id: null }, toggle)
    expect(command.label).toBe('Unpin session')
    command.action()
    expect(toggle).toHaveBeenCalledWith('s1', false)
  })

  it('offers nothing for a draft or a subagent', () => {
    expect(buildPinCommand(null, () => {})).toEqual([])
    expect(buildPinCommand({ id: 'child', pinned_at: null, parent_session_id: 'parent' }, () => {})).toEqual([])
  })
})
