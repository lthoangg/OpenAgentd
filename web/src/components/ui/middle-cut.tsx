/**
 * A name cut in its middle when it does not fit: `InvoiceLineItem…Row12.tsx`.
 * File names, folders and branches differ at the end, which an ordinary cut
 * hides. The start shortens with an ellipsis; the last characters stay.
 */
import { cn } from '@/lib/utils'

export function MiddleCut({ text, tail = 12, className }: {
  text: string
  /** Characters that stay at the end: by default an extension and what comes before it. */
  tail?: number
  className?: string
}) {
  // By code point, so an emoji or an accent is never split.
  const chars = Array.from(text)
  const at = chars.length > tail * 1.5 ? chars.length - tail : 0
  return (
    <span data-middle-cut="" className={cn('flex min-w-0 max-w-full overflow-hidden whitespace-pre', className)}>
      {at > 0 && <span className="min-w-0 truncate whitespace-pre">{chars.slice(0, at).join('')}</span>}
      <span className={at > 0 ? 'shrink-0' : 'min-w-0 truncate'}>{chars.slice(at).join('')}</span>
    </span>
  )
}
