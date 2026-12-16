/**
 * The user's keyboard shortcuts, kept by the server for every client (v3;
 * `capabilities` includes "api.keybindings"). `command` is `app.<name>` for
 * the app's table (`lib/app-shortcuts.ts`) or `plugin.<plugin>.<command>`;
 * `key: null` unbinds it. Keys are spelled Mod+Shift+E (Mod is ⌘ on
 * macOS, Ctrl elsewhere) and always carry Mod or Ctrl.
 */
import { apiBaseUrl } from '../base-url'
import { parseDetailOrThrow } from './_shared'

export interface UserKeybinding {
  command: string
  key: string | null
}

export interface UserKeymap {
  schema_version: number
  bindings: UserKeybinding[]
}

export async function getKeybindings(signal?: AbortSignal): Promise<UserKeymap> {
  const res = await fetch(`${apiBaseUrl()}/settings/keybindings`, { signal })
  if (!res.ok) await parseDetailOrThrow(res, 'GET /settings/keybindings')
  return res.json()
}

/** Replaces the whole keymap; the server answers with it as saved. */
export async function putKeybindings(bindings: UserKeybinding[]): Promise<UserKeymap> {
  const res = await fetch(`${apiBaseUrl()}/settings/keybindings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ bindings }),
  })
  if (!res.ok) await parseDetailOrThrow(res, 'PUT /settings/keybindings')
  return res.json()
}
