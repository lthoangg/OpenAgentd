/**
 * "Reveal in Finder": shows a workspace file in this computer's file manager.
 *
 * Only the desktop app can, and only while its server runs on this computer:
 * a path on another computer names nothing here.
 */
import { isLocalBackend } from '@/api/preview'
import { getPlatform } from '@/hooks/use-platform'
import { isDesktopShell } from '@/lib/desktop-shell'
import { pushFailureToast } from '@/lib/failure-toast'
import { absoluteWorkspacePath } from '@/utils/workspace'

/** The action's label in the system's own words, or ``null`` where it is not offered. */
export function revealFileLabel(): string | null {
  if (!isDesktopShell() || !isLocalBackend()) return null
  const { os } = getPlatform()
  if (os === 'macos') return 'Reveal in Finder'
  return os === 'windows' ? 'Show in File Explorer' : 'Show in file manager'
}

/** Opens the file's folder with the file selected; a toast says when that fails. */
export async function revealFile(workspace: string, path: string): Promise<void> {
  try {
    const { revealItemInDir } = await import('@tauri-apps/plugin-opener')
    await revealItemInDir(absoluteWorkspacePath(workspace, path))
  } catch (err) {
    pushFailureToast("Couldn't show the file", err, 'It may have been moved or deleted.')
  }
}
