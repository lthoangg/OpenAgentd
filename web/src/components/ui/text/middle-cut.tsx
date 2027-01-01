/**
 * A name cut in its middle when it does not fit: `InvoiceLineItem…Row12.tsx`.
 * File names, folders and branches differ at the end, which an ordinary cut
 * hides. Of a path or a branch with a slash, the folders shorten first, then
 * the start of the last name; its last characters always stay:
 * `web/src/comp…/MiddleCut.tsx`, then `…/Mid…leCut.tsx`.
 */
import { cn } from '@/lib/utils'

/** A name this much longer than its kept end is worth cutting; a shorter one stays in one piece. */
const WORTH_CUTTING = 6

export function MiddleCut({ text, tail = 12, className }: {
  text: string
  /** Characters that stay at the end: by default an extension and what comes before it. */
  tail?: number
  className?: string
}) {
  // By code point, so an emoji or an accent is never split.
  const chars = Array.from(text)
  const slash = chars.lastIndexOf('/', chars.length - 2)
  const nameAt = slash > 2 ? slash : 0
  const endAt = chars.length - nameAt > tail + WORTH_CUTTING ? chars.length - tail : nameAt
  const part = (from: number, to?: number) => chars.slice(from, to).join('')
  const box = cn('relative flex min-w-0 max-w-full overflow-hidden whitespace-pre', className)
  if (endAt === 0) return <span data-middle-cut="" className={box}><span className="min-w-0 truncate">{text}</span></span>
  return (
    <span data-middle-cut="" className={box}>
      {/* Read as one name; its parts would be read as words of their own. */}
      <span className="sr-only select-none">{text}</span>
      {/* Two characters of the code font: a letter and the dots. The start of the name shrinks by 1, so its share rounds to nothing until the folders have given all they have. */}
      {nameAt > 0 && <span aria-hidden="true" className="min-w-[2.05ch] shrink-99999 truncate whitespace-pre">{part(0, nameAt)}</span>}
      {endAt > nameAt && <span aria-hidden="true" className="min-w-0 truncate whitespace-pre">{part(nameAt, endAt)}</span>}
      <span aria-hidden="true" className="max-w-full shrink-0 truncate">{part(endAt)}</span>
    </span>
  )
}
