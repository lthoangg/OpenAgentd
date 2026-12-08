/**
 * ScrimTile — a card-filled tile under a control that floats over a scrim or
 * full-screen content (the lightbox, a full-screen diagram or app). The
 * shared Button / CloseButton / IconButton sit on it as they are, so their
 * muted glyph keeps its contrast on the dark scrim in both themes. A tile,
 * not a fill on the control: `cn` does not merge, and a quiet control's own
 * transparent fill would fight one.
 */
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

export function ScrimTile({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('rounded-surface bg-(--bg-card) shadow-(--shadow-depth)', className)}>{children}</div>
}
