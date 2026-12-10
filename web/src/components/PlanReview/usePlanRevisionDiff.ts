import { useMemo } from 'react'
import { diffLines, type DiffLine } from '@/components/ToolCall/diffUtils'
import { usePlanRevisionTextQuery } from '@/queries/usePlanRevisionsQuery'

/**
 * The line diff from revision `from` to `to` of the session plan, whose
 * current revision is `current` with text `currentText` (not fetched again).
 * `lines` is null while loading (and the texts with it); `missing` when a
 * revision was not kept or did not load.
 */
export function usePlanRevisionDiff(
  sessionId: string | null,
  current: { revision: number; content: string },
  from: number | null,
  to: number,
): { lines: DiffLine[] | null; oldText: string | null; newText: string | null; missing: boolean } {
  const fromText = usePlanRevisionTextQuery(sessionId, from)
  const toText = usePlanRevisionTextQuery(sessionId, to === current.revision ? null : to)
  const newText = to === current.revision ? current.content : toText.data
  const oldText = fromText.data
  const lines = useMemo(
    () => (typeof oldText === 'string' && typeof newText === 'string' ? diffLines(oldText, newText) : null),
    [oldText, newText],
  )
  const missing = fromText.isError || toText.isError || fromText.data === null || toText.data === null
  return lines
    ? { lines, oldText: oldText as string, newText: newText as string, missing }
    : { lines: null, oldText: null, newText: null, missing }
}
