/**
 * What changed between two revisions of the session plan.
 *
 * The server keeps every revision of the current plan
 * (`appv3/crates/agent/src/plan/revisions.rs`); the Plan tab's Changes view
 * diffs two of them on the client. It opens on "what changed since I last
 * looked": the newest revision before the shown one that the user was asked
 * to review (submitted) or approved, else the one just before it.
 *
 * Whether the tab shows the plan or its Changes, and which two revisions,
 * is kept per session here, so a transcript row can open a diff and the
 * choice survives the tab unmounting.
 */
import { create } from 'zustand'
import type { SessionPlanRevision } from '@/api/types'
import type { DiffLine } from '@/components/ToolCall/diffUtils'

/** The two revisions the Changes view compares; `null` takes the defaults. */
export interface PlanChangesRange {
  from: number | null
  to: number | null
}

interface PlanChangesView {
  /** A session absent here shows the plan itself. */
  bySession: Record<string, PlanChangesRange>
}

export const usePlanChangesView = create<PlanChangesView>(() => ({ bySession: {} }))

export function showPlanChanges(sessionId: string, range: PlanChangesRange = { from: null, to: null }): void {
  usePlanChangesView.setState((s) => ({ bySession: { ...s.bySession, [sessionId]: range } }))
}

export function closePlanChanges(sessionId: string): void {
  usePlanChangesView.setState((s) => {
    const { [sessionId]: _closed, ...rest } = s.bySession
    return { bySession: rest }
  })
}

/**
 * The revision to compare `to` with: the newest kept one before it that was
 * submitted or approved, else the newest kept one before it; `null` when
 * nothing earlier was kept.
 */
export function diffBase(kept: readonly SessionPlanRevision[], to: number): number | null {
  const before = kept.filter((r) => r.revision < to)
  const reviewed = before.filter((r) => r.submitted || r.approved)
  const pick = (list: readonly SessionPlanRevision[]) => (list.length ? Math.max(...list.map((r) => r.revision)) : null)
  return pick(reviewed) ?? pick(before)
}

export function diffCounts(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const line of lines) {
    if (line.type === 'added') added++
    else if (line.type === 'removed') removed++
  }
  return { added, removed }
}

/** "3 lines added, 1 removed", for a screen reader. */
export function diffCountsLabel({ added, removed }: { added: number; removed: number }): string {
  return `${added} ${added === 1 ? 'line' : 'lines'} added, ${removed} removed`
}
