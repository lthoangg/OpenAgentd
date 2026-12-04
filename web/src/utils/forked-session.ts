/**
 * A forked session starts with a copy of its sender's conversation. The
 * backend marks every copied row with ``extra.forked_from`` (the sender's API
 * session id); ``parseAgentBlocks`` carries it onto the blocks the row makes.
 * The copied rows are the oldest ones of the session, so the transcript
 * collapses that leading run into one divider (``ForkDivider``).
 */
import type { ContentBlock } from '@/api/types'

/** The key the backend writes on a copied row's ``extra``. */
export const FORKED_FROM_KEY = 'forked_from'
/** How many persisted rows a block stands for (carried by ``parseAgentBlocks``); absent means one. */
export const FORKED_ROWS_KEY = 'forked_rows'

/** The sender's session id on a copied row's or block's ``extra``, or ``null``. */
export function forkedFromOf(extra: Record<string, unknown> | null | undefined): string | null {
  const value = extra?.[FORKED_FROM_KEY]
  return typeof value === 'string' && value ? value : null
}

export interface ForkedPrefix {
  /** The session the copy came from. */
  senderSessionId: string
  /** The copied rows at the top of the transcript. */
  rows: number
}

export interface ForkSplit {
  /** The collapsed run, or ``null`` for a session with no copied rows at its top. */
  fork: ForkedPrefix | null
  /** The blocks after it; the same array when nothing was collapsed. */
  rest: ContentBlock[]
}

function rowsOf(block: ContentBlock): number {
  const rows = block.extra?.[FORKED_ROWS_KEY]
  return typeof rows === 'number' && rows >= 0 ? rows : 1
}

/** Splits the consecutive copied blocks at the top off the session's own. */
export function splitForkedPrefix(blocks: ContentBlock[]): ForkSplit {
  const senderSessionId = forkedFromOf(blocks[0]?.extra)
  if (!senderSessionId) return { fork: null, rest: blocks }
  let end = 0
  let rows = 0
  while (end < blocks.length && forkedFromOf(blocks[end].extra)) {
    rows += rowsOf(blocks[end])
    end += 1
  }
  return { fork: { senderSessionId, rows }, rest: blocks.slice(end) }
}

/** The divider's count in words: "12 messages". */
export function forkedRowsLabel(rows: number, more: boolean): string {
  const n = Math.max(1, rows)
  return `${n}${more ? '+' : ''} ${n === 1 && !more ? 'message' : 'messages'}`
}
