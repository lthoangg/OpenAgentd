/**
 * The attach replay (``web/src/AGENTS.md`` → State machines): what the live
 * feed does right after it attaches. The server replays the turn so far: an
 * ``queued_turn_start`` for a message it injected, then one snapshot chunk
 * of the accumulated ``thinking`` and ``message`` text per agent, before live
 * events resume.
 *
 * ``replaying`` starts at every attach. ``open`` is the window until the
 * first content frame (text, a tool event or ``done``): inside it a
 * ``queued_turn_start`` may be a replayed injection. ``spent`` lists the
 * agent and kind whose first text chunk has landed: only that first chunk
 * may be a snapshot to replace, and every later one is a plain delta, even
 * one that repeats its prefix (``"-"`` then ``"-"``). Outside ``replaying``
 * (no attach yet, or a reset) nothing is a replay, so text always appends.
 */
import { defineMachine } from '@/utils/machine'
import type { AgentStore } from './types'

export type TextKind = 'message' | 'thinking'

export type StreamReplay =
  | { kind: 'settled' }
  | { kind: 'replaying'; open: boolean; spent: string[] }

export type ReplayEvent =
  /** ``connectStream`` attached: the server replays the turn from the start. */
  | { type: 'attach' }
  /** A content frame arrived: the replay window is over. */
  | { type: 'content_frame' }
  /** The first text chunk of this kind for this agent landed. */
  | { type: 'text_chunk'; agent: string; text: TextKind }
  /** A switch to another session. */
  | { type: 'reset' }

export const REPLAY_SETTLED: StreamReplay = { kind: 'settled' }

const chunkKey = (agent: string, text: TextKind) => `${agent}\u0000${text}`
const attached = (): StreamReplay => ({ kind: 'replaying', open: true, spent: [] })

export const replayMachine = defineMachine<StreamReplay, ReplayEvent>('stream replay', {
  settled: {
    attach: attached,
    // A frame on a feed that never attached through ``connectStream`` (a test, a direct feed): no replay to end.
    content_frame: (s) => s,
    text_chunk: (s) => s,
    reset: (s) => s,
  },
  replaying: {
    // A reattach over a feed that still reads attached: the server replays again.
    attach: attached,
    content_frame: (s) => (s.open ? { ...s, open: false } : s),
    text_chunk: (s, e) => {
      const key = chunkKey(e.agent, e.text)
      return s.spent.includes(key) ? s : { ...s, spent: [...s.spent, key] }
    },
    reset: () => REPLAY_SETTLED,
  },
})

/** Inside the attach's replay window: a ``queued_turn_start`` may be a replayed injection. */
export function inReplayWindow(replay: StreamReplay): boolean {
  return replay.kind === 'replaying' && replay.open
}

/** The next text chunk of this kind for this agent may be a snapshot of what it already holds. */
export function mayReplayText(replay: StreamReplay, agent: string, text: TextKind): boolean {
  return replay.kind === 'replaying' && !replay.spent.includes(chunkKey(agent, text))
}

export function applyReplay(draft: Pick<AgentStore, 'streamReplay'>, event: ReplayEvent): void {
  draft.streamReplay = replayMachine.transition(draft.streamReplay, event)
}
