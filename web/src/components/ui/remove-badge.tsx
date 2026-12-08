/**
 * RemoveBadge — the × pinned to the corner of an attachment (a file, an
 * image, a design note, a block of plan comments). It overhangs the card,
 * so it floats on the card fill with a shadow. It is drawn 28px (24px with
 * a mouse) and widens only its touch area (`touch-hit`): Button's touch
 * floor would grow it to 40px and cover the thumbnail it removes.
 * The name is also its tooltip, through the app's title layer.
 */
import { X } from 'lucide-react'

import { cn } from '@/lib/utils'

export function RemoveBadge({ label, onRemove, className }: {
  /** What it removes: "Remove file", "Remove design feedback". */
  label: string
  onRemove: () => void
  className?: string
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(event) => {
        // The card under it opens its file; the badge only removes.
        event.stopPropagation()
        onRemove()
      }}
      className={cn(
        'touch-hit absolute -top-2 -right-2 z-10 flex size-7 items-center justify-center rounded-full bg-(--bg-card) text-(--color-text-muted) shadow-(--shadow-depth) transition-colors hover:bg-(--color-fill-hover) hover:text-(--color-text) md:-top-1.5 md:-right-1.5 md:size-6',
        className,
      )}
    >
      <X size={12} aria-hidden="true" />
    </button>
  )
}
