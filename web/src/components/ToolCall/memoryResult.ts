/**
 * Reads a `memory` call's result (`appv3_memory::edit::apply`): which page
 * it changed and how much of a pinned page's room is used. The server sends
 * these results with the call (`result_rides_inline`), so a closed row can
 * say what was saved; change both together.
 */

export type MemoryOutcome =
  | { kind: 'saved'; page: string; room: string }
  | { kind: 'removed' | 'deleted' | 'unchanged'; page: string; room: null }
  | { kind: 'refused'; page: null; room: null }

const OUTCOMES: [RegExp, MemoryOutcome['kind']][] = [
  [/^Saved to (.+) \(([^)]*)\)\.$/, 'saved'],
  [/^Removed from (.+)\.$/, 'removed'],
  [/^Deleted (.+)\.$/, 'deleted'],
  [/^Already in (.+?); nothing changed\.$/, 'unchanged'],
]

export function parseMemoryResult(result: string | undefined): MemoryOutcome | null {
  const text = result?.trimStart() ?? ''
  if (!text) return null
  if (/^(Error: )?Memory not saved:/.test(text)) return { kind: 'refused', page: null, room: null }
  // The first line: a note may follow ("Note: … is now 9 KB").
  const first = text.split('\n', 1)[0].trimEnd()
  for (const [re, kind] of OUTCOMES) {
    const m = first.match(re)
    if (!m) continue
    return kind === 'saved' ? { kind, page: m[1], room: m[2] } : { kind, page: m[1], room: null } as MemoryOutcome
  }
  return null
}

/** The closed row's words after its target: "saved", "removed", "not saved". */
export function memorySummary(outcome: MemoryOutcome): string {
  switch (outcome.kind) {
    case 'saved': return 'saved'
    case 'removed': return 'removed'
    case 'deleted': return 'page deleted'
    case 'unchanged': return 'already saved'
    case 'refused': return 'not saved'
  }
}

/**
 * The row's meta column after a save: how full the page is ("406 / 1,000"
 * chars of a pinned page, "2 KB" of another), lined up with the other rows'
 * numbers.
 */
export function memoryRoom(outcome: MemoryOutcome): string | null {
  return outcome.kind === 'saved' ? outcome.room.replace(/ chars$/, '') : null
}

/** Whether Undo can put the page back: something was written. */
export function memoryUndoable(outcome: MemoryOutcome): boolean {
  return outcome.kind === 'saved' || outcome.kind === 'removed' || outcome.kind === 'deleted'
}
