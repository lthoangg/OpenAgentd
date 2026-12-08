/** Shown over the window while files are dragged over it: they attach to the composer. */
import { FileUp } from 'lucide-react'

export function FileDropOverlay() {
  return (
    // The window's scrim with one floating card on it: a hairline and the depth shadow, no blur.
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-(--color-overlay) p-4 drag-overlay-enter">
      <div className="flex flex-col items-center gap-2 rounded-surface border border-(--color-border-subtle) bg-(--bg-card) px-8 py-6 shadow-(--shadow-depth) drag-card-enter">
        <FileUp size={16} className="text-(--color-accent) oa-breathe" />
        <span className="text-sm text-(--color-text)">
          Drop files to attach
        </span>
      </div>
    </div>
  )
}
