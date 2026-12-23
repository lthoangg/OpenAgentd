/**
 * The macOS notch island's settings. The desktop shell owns them (it runs
 * the island and its event feed), so they are read and written over IPC
 * rather than stored in this window.
 */
import { useEffect } from 'react'
import { getPlatform } from '@/hooks/use-platform'
import { isDesktopShell } from '@/lib/desktop-shell'
import type { IslandSettings } from '@/island/status'

export type { IslandSettings }

export const ISLAND_SETTINGS_EVENT = 'island-settings-changed'

/** Only the macOS desktop app has a notch island. */
export function supportsIsland(): boolean {
  const platform = getPlatform()
  return platform.isTauri && platform.os === 'macos'
}

/** The current settings, or null where there is no island or the shell can't say. */
export async function readIslandSettings(): Promise<IslandSettings | null> {
  if (!supportsIsland()) return null
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const settings = await invoke<IslandSettings | null>('island_settings')
    return settings && typeof settings.enabled === 'boolean' ? settings : null
  } catch {
    return null
  }
}

/** Change some settings; resolves to all of them as saved. */
export async function updateIslandSettings(patch: Partial<IslandSettings>): Promise<IslandSettings> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<IslandSettings>('island_update_settings', { patch })
}

/** Follow changes made elsewhere (the notch's menu, another window). Resolves to an unsubscribe. */
export async function listenIslandSettings(onChange: (settings: IslandSettings) => void): Promise<() => void> {
  if (!supportsIsland()) return () => {}
  try {
    const { listen } = await import('@tauri-apps/api/event')
    return await listen<IslandSettings | null>(ISLAND_SETTINGS_EVENT, (event) => {
      if (event.payload && typeof event.payload.enabled === 'boolean') onChange(event.payload)
    })
  } catch {
    return () => {}
  }
}

/**
 * Tell the shell which session this window shows. Two things depend on it:
 * the island keeps a finished session as unread until it is on screen in the
 * focused window, and the session → window router (island, tray,
 * notifications, "Open in new window") brings forward the window that
 * already shows a session instead of opening it twice. So every desktop
 * app window reports, whether or not the notch is there (it is macOS-only).
 * The shell knows which window has focus, so this only reports changes.
 */
export function useReportShownSession(sessionId: string | null | undefined, covered = false): void {
  useEffect(() => {
    if (!isDesktopShell()) return
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('island_viewing', { sessionId: sessionId ?? null, covered }))
      .catch(() => {})
  }, [sessionId, covered])
}
