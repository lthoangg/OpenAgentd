/**
 * One thing attached to the message (a file, a long paste, notes from the
 * Preview or Plan tab): a small chip inside the message box, above the text,
 * with its own ×. Chips wrap, so none hides past an edge; the sent message
 * shows its files as the same kind of chip (``AgentView/UserBubble``).
 */
import type { ReactNode } from 'react'
import { X } from 'lucide-react'

/** What the chip opens, or what it says when it opens nothing: an icon, then a name. */
export const CHIP_BODY_CLASS = 'flex h-full min-w-0 items-center gap-2 pr-1 pl-2 text-left'

export function AttachmentChip({ removeLabel, onRemove, children }: {
  /** What the × does, by name: "Remove notes.txt". */
  removeLabel: string
  onRemove: () => void
  /** One element with ``CHIP_BODY_CLASS``. */
  children: ReactNode
}) {
  return (
    // A new chip fades in where it lands.
    <li className="oa-fade-in flex h-8 max-w-60 min-w-0 items-center rounded-control bg-(--bg-key) text-xs text-(--color-text) pointer-coarse:h-9">
      {children}
      <button
        type="button"
        aria-label={removeLabel}
        title={removeLabel}
        onClick={onRemove}
        className="touch-hit relative flex h-full w-7 shrink-0 items-center justify-center rounded-control text-(--color-text-muted) hover:text-(--color-text) pointer-coarse:w-9"
      >
        <X size={16} aria-hidden="true" />
      </button>
    </li>
  )
}
