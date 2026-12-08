/**
 * The command palette's Switch Server…: the builtin sidecar, the other
 * computers of the account (desktop), and every saved server, each
 * connecting this window on Enter.
 *
 * Pure so the list is testable from plain data; ``usePaletteServerCommands``
 * supplies the status and each server's health, and wires the handlers to the
 * same connect code Settings → Local servers uses.
 */
import { savedServerTitle, type AppBackendStatus, type SavedAppServer } from '@/lib/app-backend'
import { normalizeServerBaseUrl } from '@/lib/backend-switch'
import { STATUS } from '@/lib/status'
import type { Command } from '../CommandPalette'

export const SERVER_COMMAND_ID = 'switch-server'

export type ServerHealth = 'checking' | 'online' | 'offline'

/** A computer of the account, as "Your computers" lists it. */
export interface PaletteComputer {
  device_id: string
  label: string
  /** Its row's line: "Connected", "Can't reach", "Current · on your network", … */
  line: string
  /** The window is on it now. */
  current: boolean
}

export interface ServerCommandsInput {
  /** ``null`` outside the desktop shell: there is nothing to switch. */
  status: AppBackendStatus | null
  /** Per server, by normalized base URL. */
  health: Record<string, ServerHealth>
  /** The account's other computers (none when signed out, or not a client). */
  computers?: PaletteComputer[]
}

export interface ServerCommandHandlers {
  useBundled: () => void
  useExternal: (server: SavedAppServer) => void
  /** Opens a computer of the account in this window. */
  useComputer?: (computer: PaletteComputer) => void
  /** Opens Settings → Local servers to add, edit or remove servers. */
  manage: () => void
  /** The page opened: check every saved server. */
  checkHealth: () => void
}

const HEALTH_LABEL: Record<ServerHealth, string> = {
  checking: STATUS.connecting.label,
  online: STATUS.connected.label,
  offline: STATUS.unreachable.label,
}

export function buildServerCommands(input: ServerCommandsInput, handlers: ServerCommandHandlers): Command[] {
  const { status, health, computers = [] } = input
  if (!status) return []
  const onExternal = status.mode === 'external' || status.external
  const currentBase = normalizeServerBaseUrl(status.base_url)

  const rows: Command[] = []
  if (status.supports_bundled !== false) {
    const current = !onExternal
    rows.push({
      id: 'server:bundled',
      label: 'This computer',
      description: current
        ? 'Current · runs inside this app'
        : status.sidecar_running
          ? 'Runs inside this app'
          : 'Stopped · starts when selected',
      keywords: 'builtin built-in server bundled local sidecar',
      // Already on it: nothing to do (selecting just closes the palette).
      action: current ? () => {} : handlers.useBundled,
    })
  }
  for (const computer of computers) {
    rows.push({
      id: `server:computer:${computer.device_id}`,
      label: computer.label,
      description: computer.line,
      keywords: 'account computer server remote relay',
      action: computer.current || !handlers.useComputer ? () => {} : () => handlers.useComputer?.(computer),
    })
  }
  for (const server of status.servers) {
    const base = normalizeServerBaseUrl(server.base_url)
    const current = onExternal && base === currentBase
    const state = HEALTH_LABEL[health[base] ?? 'checking']
    rows.push({
      id: `server:${base}`,
      // Its name (yours, else its computer's) and one status line; the
      // address is a keyword, so typing it still finds the row.
      label: savedServerTitle({ ...server, base_url: base }, status.computer_names),
      description: `${current ? 'Current · ' : ''}${state}`,
      keywords: `remote saved server ${base}`,
      action: current ? () => {} : () => handlers.useExternal(server),
    })
  }
  rows.push({
    id: 'server:manage',
    label: 'Add or manage computers…',
    description: 'Settings → Local servers',
    keywords: 'add edit remove new servers',
    browseOnly: true,
    action: handlers.manage,
  })

  return [{
    id: SERVER_COMMAND_ID,
    group: 'Navigation',
    label: 'Switch computer…',
    description: 'Use this computer or another one',
    keywords: 'server servers backend remote builtin built-in sidecar connection connect',
    page: { placeholder: 'Search computers…', commands: rows },
    onOpenPage: handlers.checkHealth,
    action: () => {},
  }]
}
