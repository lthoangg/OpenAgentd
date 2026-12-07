/**
 * InlineCode — a path, a key or a command inside a sentence: mono at the
 * code step on the keycap wash, so it reads the same in Settings, the canvas
 * and the transcript. `INLINE_CODE` is the class for a caller that renders
 * its own element (Markdown).
 */
import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

export const INLINE_CODE = 'rounded-xs bg-(--bg-key) px-1 py-px font-mono text-[0.92em] text-(--color-text) [overflow-wrap:anywhere]'

export function InlineCode({ children, className }: { children: ReactNode; className?: string }) {
  return <code className={cn(INLINE_CODE, className)}>{children}</code>
}
