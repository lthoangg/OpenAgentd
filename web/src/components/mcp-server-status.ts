/**
 * The one mapping from a connector's state to words and a tone, so the same
 * connector reads the same in Settings and in the session's Connectors list.
 */
import { type ServerStatus } from '@/api/client'
import { STATUS, type StatusView } from '@/lib/status'
import { plural } from '@/lib/plural'

export function mcpServerStatus(server: ServerStatus): StatusView {
  if (!server.enabled) return STATUS.off
  if (server.state === 'needs_approval') return STATUS.needsApproval
  if (server.state === 'auth_required') return STATUS.needsSignIn
  if (server.state === 'ready') {
    const count = server.tool_names.length
    return count > 0 ? { ...STATUS.ready, label: `Ready, ${plural(count, 'tool')}` } : STATUS.ready
  }
  if (server.state === 'starting') return STATUS.starting
  if (server.state === 'error') return STATUS.error
  return STATUS.stopped
}
