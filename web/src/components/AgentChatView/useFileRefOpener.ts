/**
 * How a file link in the transcript opens: in the canvas (a file, its diff,
 * an attachment; a local address in the Preview tab) while the chat has a
 * workspace, else not at all.
 */
import { useMemo } from 'react'
import type { FileRefOpener } from '../FileRefLink'
import { previewsAvailable } from '@/api/preview'
import { workspaceRelativePath } from '@/utils/file-refs'
import type { useOverlayState } from './useOverlayState'

type Openers = Pick<ReturnType<typeof useOverlayState>, 'handleFileRefOpen' | 'handleDiffOpen' | 'handleOpenPreview' | 'handleOpenAttachment'>

export function useFileRefOpener(
  workspace: string | null,
  /** Desktop with a workspace: attachments open as canvas tabs. */
  dockViewsEnabled: boolean,
  { handleFileRefOpen, handleDiffOpen, handleOpenPreview, handleOpenAttachment }: Openers,
): FileRefOpener | undefined {
  return useMemo<FileRefOpener | undefined>(() => (workspace
    ? {
        workspace,
        canOpen: (ref) => workspaceRelativePath(ref.path, workspace) !== null,
        open: (ref) => void handleFileRefOpen(ref),
        openDiff: (ref) => void handleDiffOpen(ref),
        ...(previewsAvailable() ? { openPreview: handleOpenPreview } : {}),
        // Phones keep the full-screen lightbox, with pinch-zoom and swipe.
        ...(dockViewsEnabled ? { openAttachment: handleOpenAttachment } : {}),
      }
    : undefined), [dockViewsEnabled, handleDiffOpen, handleFileRefOpen, handleOpenAttachment, handleOpenPreview, workspace])
}
