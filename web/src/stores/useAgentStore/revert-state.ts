/**
 * Whether the session is stepped back, and whether an undo or redo is
 * running (``web/src/AGENTS.md`` → State machines).
 *
 * - ``live``: nothing is undone.
 * - ``reverting`` / ``redoing``: the command is out. It carries the settled
 *   state it started from, which stands (for the boundary the transcript
 *   hides from) until the reply, and which a failure returns to. A second
 *   undo or redo cannot start meanwhile: ``can`` says no.
 * - ``reverted``: messages after ``boundary`` (an epoch time, or ``null``
 *   when only the row's id names it) are hidden; ``keepsFiles`` says the
 *   undo left the workspace files alone, so Redo does too.
 *
 * ``reverted`` carries the hidden tail of every stream (the blocks after the
 * boundary, by ``agentStreams`` key): ``live`` structurally has none. The
 * undo notice (how many prompts are undone, their preview) is derived from a
 * tail, never stored. ``splitAtBoundary`` (``helpers.ts``) cuts a stream's
 * blocks and returns the tail the caller hands to the machine.
 */
import { defineMachine } from '@/utils/machine'
import type { ContentBlock, MessageAttachment } from '@/api/types'
import { isDirectUserBlock, splitAtBoundary } from './helpers'
import type { AgentStore } from './types'

/** Each stream's blocks hidden by the undo, by ``agentStreams`` key. */
export type HiddenTails = Readonly<Record<string, readonly ContentBlock[]>>

export type SettledRevert =
  | { kind: 'live' }
  | { kind: 'reverted'; boundary: number | null; keepsFiles: boolean; hidden: HiddenTails }

export type Revert =
  | SettledRevert
  /** An undo is out. */
  | { kind: 'reverting'; from: SettledRevert }
  /** A redo is out. */
  | { kind: 'redoing'; from: SettledRevert }

interface Settling {
  boundary: number | null
  keepsFiles: boolean
  hidden: HiddenTails
}

export type RevertEvent =
  | { type: 'undo_start' }
  /** The undo succeeded: messages after ``boundary`` are hidden; ``hidden`` is what each stream cut off. */
  | ({ type: 'undone' } & Settling)
  | { type: 'redo_start' }
  /** The redo succeeded; ``boundary`` is the next undone message, ``null`` when none is left. */
  | ({ type: 'redone' } & Settling)
  /** The command failed: nothing changed. */
  | { type: 'fail' }
  /** The server has nothing left to redo. */
  | { type: 'nothing_to_redo' }
  /** A history page says where the boundary is (``null``: none) and what it hides. */
  | ({ type: 'sync' } & Settling)
  /** A send or a compaction made the undone messages permanent. */
  | { type: 'clear' }
  /** A switch to another session, or a new draft. */
  | { type: 'reset' }

export const REVERT_LIVE: Revert = { kind: 'live' }

/** A reverted state for a store seed. */
export const revertedAt = (boundary: number | null, keepsFiles = false, hidden: HiddenTails = {}): Revert => ({ kind: 'reverted', boundary, keepsFiles, hidden })

const LIVE: SettledRevert = { kind: 'live' }
const toLive = (): Revert => REVERT_LIVE
const hidesNothing = (hidden: HiddenTails): boolean => Object.values(hidden).every((tail) => tail.length === 0)
/** Nothing is undone: no time, and no stream cut anything off. */
const settle = (e: Settling): SettledRevert =>
  e.boundary === null && hidesNothing(e.hidden) ? LIVE : { kind: 'reverted', boundary: e.boundary, keepsFiles: e.keepsFiles, hidden: e.hidden }
const toReverted = (e: Settling): Revert => ({ kind: 'reverted', boundary: e.boundary, keepsFiles: e.keepsFiles, hidden: e.hidden })
const startUndo = (s: SettledRevert): Revert => ({ kind: 'reverting', from: s })
const startRedo = (s: SettledRevert): Revert => ({ kind: 'redoing', from: s })

export const revertMachine = defineMachine<Revert, RevertEvent>('revert', {
  live: {
    undo_start: startUndo,
    redo_start: startRedo,
    // Nothing undone: a page that agrees, or a stale reply, changes nothing.
    nothing_to_redo: (s) => s,
    sync: (_s, e) => settle(e),
    clear: (s) => s,
    reset: toLive,
  },
  reverted: {
    undo_start: startUndo,
    redo_start: startRedo,
    sync: (_s, e) => settle(e),
    clear: toLive,
    reset: toLive,
  },
  reverting: {
    undone: (_s, e) => toReverted(e),
    fail: (s) => s.from,
    // A page read meanwhile is the new place to return to.
    sync: (_s, e) => ({ kind: 'reverting', from: settle(e) }),
    // A send meanwhile makes what stood undone permanent; the undo still lands.
    clear: () => ({ kind: 'reverting', from: LIVE }),
    reset: toLive,
  },
  redoing: {
    redone: (_s, e) => settle(e),
    fail: (s) => s.from,
    nothing_to_redo: toLive,
    sync: (_s, e) => ({ kind: 'redoing', from: settle(e) }),
    clear: () => ({ kind: 'redoing', from: LIVE }),
    reset: toLive,
  },
})

/** An undo or a redo is out: another cannot start. */
export function isRevertBusy(r: Revert): boolean {
  return r.kind === 'reverting' || r.kind === 'redoing'
}

const settledState = (r: Revert): SettledRevert => (r.kind === 'reverting' || r.kind === 'redoing' ? r.from : r)

/** The time after which messages are hidden; ``null`` when none is (or only an id names it). */
export function revertBoundaryTime(r: Revert): number | null {
  const s = settledState(r)
  return s.kind === 'reverted' ? s.boundary : null
}

/** The undo left the workspace files alone, so Redo does too. */
export function revertKeepsFiles(r: Revert): boolean {
  const s = settledState(r)
  return s.kind === 'reverted' && s.keepsFiles
}

const NO_BLOCKS: ContentBlock[] = []

/** The blocks the undo hid from stream ``key``; none when nothing is undone. */
export function hiddenTail(r: Revert, key: string | null): ContentBlock[] {
  const s = settledState(r)
  return (s.kind === 'reverted' && key !== null ? (s.hidden[key] as ContentBlock[] | undefined) : undefined) ?? NO_BLOCKS
}

/** What the notice above the composer shows of an undone prompt. */
export interface RevertedMessage {
  role: string
  content: string
  attachments?: MessageAttachment[]
}

const NO_MESSAGES: RevertedMessage[] = []
const previews = new WeakMap<readonly ContentBlock[], { count: number; messages: RevertedMessage[] }>()

function previewOf(tail: readonly ContentBlock[]) {
  if (tail.length === 0) return { count: 0, messages: NO_MESSAGES }
  let cached = previews.get(tail)
  if (!cached) {
    const undone = tail.filter((b) => isDirectUserBlock(b) || b.type === 'compaction')
    cached = {
      count: undone.length,
      messages: undone
        .map((b) => ({
          role: 'user',
          content: b.type === 'compaction' ? 'Earlier messages summarized' : (b.content ?? ''),
          attachments: b.type === 'user' ? b.attachments : undefined,
        }))
        .filter((m) => m.content.trim().length > 0 || (m.attachments && m.attachments.length > 0)),
    }
    previews.set(tail, cached)
  }
  return cached
}

/** How many prompts (and compactions) the undo hid from stream ``key``. */
export function revertedCountOf(r: Revert, key: string | null): number {
  return previewOf(hiddenTail(r, key)).count
}

/** The preview of the undone prompts of stream ``key``. The same array for the same tail. */
export function revertedMessagesOf(r: Revert, key: string | null): RevertedMessage[] {
  return previewOf(hiddenTail(r, key)).messages
}

/**
 * Cut every stream at the boundary and return what each one hid, for the
 * ``undone`` / ``redone`` / ``sync`` event that follows. A stream starts from
 * the tail it already hid, so a redo or a deeper undo sees all of it. The
 * unsynced tags go: the cut makes them stale.
 */
export function cutStreams(
  draft: Pick<AgentStore, 'agentStreams' | 'revertState'>,
  boundaryTime: number | null,
  options: { includeCurrent?: boolean; boundaryId?: string | null; boundaryContent?: string | null } = {},
): Record<string, ContentBlock[]> {
  const hidden: Record<string, ContentBlock[]> = {}
  for (const [key, stream] of Object.entries(draft.agentStreams)) {
    stream._unsyncedBlockIds = []
    hidden[key] = splitAtBoundary(stream, hiddenTail(draft.revertState, key), boundaryTime, options)
  }
  return hidden
}

export function applyRevert(draft: Pick<AgentStore, 'revertState'>, event: RevertEvent): void {
  draft.revertState = revertMachine.transition(draft.revertState, event)
}
