/**
 * How much of a memory page each session is shown. `preferences.md` and
 * `user.md` are pinned in full up to a limit (`appv3_memory::pinned_limit`);
 * past it the rest is cut, so the page list and the editor say how full
 * they are. Other pages show their size.
 */
import { formatInt } from '@/utils/format'
import type { MemoryPageSummary } from '@/api/client'

/** Must match `MAX_PREFERENCES_CHARS` and `MAX_USER_PROFILE_CHARS`. */
export const PINNED_LIMITS: Readonly<Record<string, number>> = { 'preferences.md': 1500, 'user.md': 1000 }

/**
 * The length that counts against the limit: the body without frontmatter,
 * trimmed, in Unicode code points, as the backend counts it (Rust `chars()`).
 */
export function shownChars(content: string): number {
  let text = content.replace(/\r\n?/g, '\n')
  const fm = text.match(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(\n|$)/)
  if (fm) text = text.slice(fm[0].length)
  const body = text.trim()
  const surrogatePairs = body.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0
  return body.length - surrogatePairs
}

/** The list row's figure: "1,574 / 1,500" for a pinned page, "21 KB" for another. */
export function pageRoom(page: MemoryPageSummary): { label: string; over: boolean } | null {
  if (typeof page.limit === 'number' && typeof page.chars === 'number') {
    return { label: `${formatInt(page.chars)} / ${formatInt(page.limit)}`, over: page.chars > page.limit }
  }
  if (typeof page.bytes === 'number') return { label: `${Math.max(1, Math.ceil(page.bytes / 1024))} KB`, over: false }
  return null
}
