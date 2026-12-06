/** Shown over the window while files are dragged over it: they attach to the composer. */
import { FileUp } from 'lucide-react'

export function FileDropOverlay() {
  return (
    <div className="pointer-events-none fixed inset-0 z-50 p-4 drag-overlay-enter">
      <div className="w-full h-full rounded-lg border-2 border-dashed border-(--color-accent)/30 bg-(--bg-card)/80 backdrop-blur-xs reduce-transparency:bg-(--bg-card) reduce-transparency:backdrop-blur-none flex flex-col items-center justify-center gap-2 drag-card-enter">
        <FileUp size={16} className="text-(--color-accent) oa-breathe" />
        <span className="text-sm font-medium text-(--color-text)">
          Drop files to attach
        </span>
      </div>
    </div>
  )
}
