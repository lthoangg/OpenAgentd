import { getPlatform } from '@/hooks/use-platform'

export type UpdateStatus = {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'up_to_date' | 'error'
  version?: string | null
  current_version?: string
  notes?: string | null
  downloaded_bytes?: number | null
  total_bytes?: number | null
  message?: string | null
  /**
   * Android only: `apk` downloads and opens the Android installer. Absent on
   * desktop.
   */
  channel?: 'apk' | null
  /** Desktop, downloaded: quitting installs it (macOS). */
  installs_on_quit?: boolean
  /** Desktop, downloaded: the last try to install this version did not happen. */
  missed?: boolean
}

/**
 * Whether this shell updates itself: the desktop apps and Android do. The
 * browser build has no updater, and on iOS TestFlight and the App Store
 * deliver and announce new builds themselves.
 */
export function hasInAppUpdates(): boolean {
  const { isTauri, os } = getPlatform()
  return isTauri && os !== 'ios'
}

/** Linux asks for the user's password on every install. */
export function asksForPassword(): boolean {
  const { isTauri, os } = getPlatform()
  return isTauri && os === 'linux'
}

/**
 * How long an install may take before the app restarts. On Linux someone has
 * to type a password first.
 */
export function restartTimeoutMs(): number {
  return asksForPassword() ? 10 * 60_000 : 60_000
}

/** Ask the release feed now. On the desktop the shell downloads what it finds. */
export async function checkForUpdates(): Promise<UpdateStatus> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<UpdateStatus>('updater_check')
}

/** Desktop: where the update the shell looks after is now. */
export async function readUpdateState(): Promise<UpdateStatus> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<UpdateStatus>('updater_state')
}

/** Desktop: the version this app was just updated to, told once. */
export async function takeUpdatedVersion(): Promise<string | null> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string | null>('updater_updated')
}

export async function downloadUpdate(): Promise<UpdateStatus> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<UpdateStatus>('updater_download')
}

export type ReleaseNotes = {
  version: string
  url: string
  body: string
}

export async function installUpdate(): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('updater_install')
}

export async function fetchReleaseNotes(version: string): Promise<ReleaseNotes> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<ReleaseNotes>('updater_release_notes', { version })
}
