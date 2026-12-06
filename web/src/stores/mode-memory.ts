/**
 * The last Build / Plan pick, per computer and project, kept on this device.
 *
 * A new chat in a project starts in the mode last picked there (⇧Tab or the
 * mode chip), on the computer this window talks to: the server's API base
 * names the computer, the workspace path the project. Client-side only; the
 * server stores each session's own mode.
 */
import type { SessionInteractionMode } from '@/api/types'
import { apiBaseUrl } from '@/api/base-url'

const KEY = 'oa-last-mode'

type Picks = Record<string, SessionInteractionMode>

function read(): Picks {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Picks) : {}
  } catch {
    return {}
  }
}

const slot = (workspace: string, server: string) => `${server}\n${workspace}`

/** The mode last picked in ``workspace`` on ``server``; undefined before any pick. */
export function lastMode(workspace: string, server: string = apiBaseUrl()): SessionInteractionMode | undefined {
  const mode = read()[slot(workspace, server)]
  return mode === 'code' || mode === 'plan' ? mode : undefined
}

export function rememberMode(workspace: string, mode: SessionInteractionMode, server: string = apiBaseUrl()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), [slot(workspace, server)]: mode }))
  } catch {
    // Storage full or blocked: the pick just is not remembered.
  }
}
