/**
 * Reads a `memory` call's result (`appv3_memory::edit::apply`): which page
 * it changed and how much of a pinned page's room is used. The server sends
 * these results with the call (`result_rides_inline`), so a closed row can
 * say what was saved; change both together.
 */
import { parsePartialJSON } from './displayText'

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

/**
 * What a `memory` call asks to change, from its arguments: lines it takes
 * out and puts in (a save, a save with `replaces`, a forget), the whole
 * page deleted, or the page a rewrite writes. A forget's `text` is a
 * fragment: the whole line holding it goes.
 */
export type MemoryChange =
  | { kind: 'lines'; action: 'save' | 'forget'; removed: string[]; added: string[] }
  | { kind: 'delete-page' }
  | { kind: 'page'; content: string }

const lines = (text: string) => text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
const field = (args: Record<string, unknown>, key: string) => (typeof args[key] === 'string' && (args[key] as string).trim() ? (args[key] as string) : null)

export function memoryChange(args: Record<string, unknown>): MemoryChange | null {
  const text = field(args, 'text')
  switch (args.action ?? 'save') {
    case 'rewrite': {
      const content = field(args, 'content')
      return content ? { kind: 'page', content: content.replace(/\r\n?/g, '\n') } : null
    }
    case 'forget':
      return text ? { kind: 'lines', action: 'forget', removed: lines(text), added: [] } : { kind: 'delete-page' }
    case 'save': {
      if (!text) return null
      const replaces = field(args, 'replaces')
      return { kind: 'lines', action: 'save', removed: replaces ? lines(replaces) : [], added: lines(text) }
    }
    default:
      return null
  }
}

/**
 * The part of a `memory` result the closed row does not already say: the
 * note after the first line, a refusal's reason, or a result it cannot read.
 */
export function memoryResultDetail(result: string | undefined): string | null {
  const text = result?.trim() ?? ''
  if (!text) return null
  const outcome = parseMemoryResult(text)
  if (!outcome) return text
  if (outcome.kind === 'refused') return text.replace(/^(Error: )?Memory not saved:\s*/, '') || null
  return text.split('\n').slice(1).join('\n').trim() || null
}

/** Whether the open row has anything to show: a change or a result detail. */
export function memoryShowsDetails(args: string, result: string | undefined): boolean {
  return Boolean(memoryChange(parsePartialJSON(args)) || memoryResultDetail(result))
}
