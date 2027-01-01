import { describe, expect, it } from 'bun:test'

import { mcpServerStatus } from '@/components/mcp-server-status'
import type { ServerStatus } from '@/api/client'

function status(state: ServerStatus['state'], over: Partial<ServerStatus> = {}) {
  return mcpServerStatus({ name: 'github', transport: 'stdio', enabled: true, state, error: null, tool_names: [], started_at: null, config: null, ...over })
}

describe('mcpServerStatus', () => {
  it('says what a connector needs or what failed, with its tone', () => {
    expect(status('auth_required')).toEqual({ label: 'Needs sign-in', tone: 'warning' })
    expect(status('error', { error: 'spawn npx ENOENT' })).toEqual({ label: 'Error', tone: 'error' })
  })

  it('counts the tools of a ready one', () => {
    expect(status('ready', { tool_names: ['a', 'b'] }).label).toBe('Ready, 2 tools')
    expect(status('ready', { tool_names: ['a'] }).label).toBe('Ready, 1 tool')
  })

  it('says Off for one that is off, whatever its last state', () => {
    expect(status('auth_required', { enabled: false }).label).toBe('Off')
  })
})
