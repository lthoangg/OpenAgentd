/**
 * CanvasButton — shows and hides the canvas (⌘D), from one fixed place: the
 * top right corner of the stage. It is drawn over the chat header while the
 * canvas is hidden and over the end of the canvas's own strip while it shows,
 * so it never moves, and a second click undoes the first whatever slides in
 * between. Both leave it room (``stage/CanvasButtonRoom``). It is pressed while
 * the canvas shows; the tip says what a click does.
 *
 * While the canvas is hidden and the workspace has uncommitted changes, their
 * number stands before the icon (the Changes tab's count), and the tip and
 * description name it.
 */
import { PanelRight } from 'lucide-react'
import { IconButton } from '@/components/ui/icon-button'
import { hasWindowCaption, usePlatform } from '@/hooks/use-platform'
import { cn } from '@/lib/utils'
import { changedFilesLabel, shortChangeCount, useWorkspaceChangeCount } from './useWorkspaceChangeCount'

export function CanvasButton({ open, onToggle, workspace, isChat }: { open: boolean; onToggle: () => void; workspace: string; isChat: boolean }) {
  const changeCount = useWorkspaceChangeCount(workspace, isChat)
  // Windows: the page's caption buttons take the last 3 × 46px of the window.
  const captionInset = hasWindowCaption(usePlatform())
  const count = !open && changeCount ? changeCount : 0
  const changed = count > 0 ? changedFilesLabel(count) : undefined
  return (
    // Centred on the header's height, inside the panel's hairline. The panel's own
    // tone is under the button: the strip's tabs pass below as the canvas slides.
    <div data-canvas-button="" className={cn('absolute top-px z-20 flex h-(--spacing-app-header) items-center', captionInset ? 'right-34.5' : 'right-0.5')}>
      <div className="flex rounded-control bg-(--bg-page)">
        <IconButton
          label="Canvas"
          aria-description={changed}
          tooltip={`${open ? 'Hide' : 'Show'} canvas`}
          shortcut="workspaceFiles"
          tooltipNote={changed}
          pressed={open}
          onClick={onToggle}
          className={cn('focus-visible:ring-inset', count > 0 && 'w-auto! gap-2 pr-2! pl-2!')}
        >
          {count > 0 && <span data-canvas-change-count="" aria-hidden="true" className="font-mono text-meta tabular-nums">{shortChangeCount(count)}</span>}
          <PanelRight aria-hidden="true" />
        </IconButton>
      </div>
    </div>
  )
}
