/**
 * How a file link in the transcript opens: in the canvas (a file, its diff,
 * a page, an attachment) while the chat has a workspace, else not at all.
 * A workspace .html page opens in the Preview tab, where it renders; a link
 * to one of its lines opens its source.
 */
import { useMemo } from 'react'
import type { FileRefOpener } from '../FileRefLink'
import { previewsAvailable } from '@/api/preview'
import { workspaceRelativePath } from '@/utils/file-refs'
import type { useOverlayState } from './useOverlayState'

const HTML_FILE = /\.html?$/i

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
        open: (ref) => {
          const rel = workspaceRelativePath(ref.path, workspace)
          if (rel && HTML_FILE.test(rel) && !ref.line && previewsAvailable()) handleOpenPreview({ kind: 'file', path: rel })
          else void handleFileRefOpen(ref)
        },
        openDiff: (ref) => void handleDiffOpen(ref),
        ...(previewsAvailable() ? { openPreview: handleOpenPreview } : {}),
        // Phones keep the full-screen lightbox, with pinch-zoom and swipe.
        ...(dockViewsEnabled ? { openAttachment: handleOpenAttachment } : {}),
      }
    : undefined), [dockViewsEnabled, handleDiffOpen, handleFileRefOpen, handleOpenAttachment, handleOpenPreview, workspace])
}
