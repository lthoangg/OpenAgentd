/**
 * A request to switch the session's interaction mode (``web/src/AGENTS.md``
 * → State machines): from the PATCH going out until its reply lands.
 *
 * ``isModeSwitching`` is what the toggle reads to disable itself. ``seq``
 * counts the requests, so only the newest reply may adopt the mode, the
 * queued mode and the run, or report a failure: an older reply that arrives
 * last (or after the session was left) is dropped.
 */
import { defineMachine } from '@/utils/machine'
import type { SessionInteractionMode } from '@/api/types'
import type { AgentStore } from './types'

export type ModeSwitch =
  | { kind: 'settled'; seq: number }
  /** Request ``seq`` for ``mode`` is out. */
  | { kind: 'switching'; seq: number; mode: SessionInteractionMode }

export type ModeSwitchEvent =
  | { type: 'request'; mode: SessionInteractionMode }
  | { type: 'reply'; seq: number }
  | { type: 'fail'; seq: number }
  /** A switch to another session, or a new draft. */
  | { type: 'reset' }

export const MODE_SETTLED: ModeSwitch = { kind: 'settled', seq: 0 }

const request = (s: ModeSwitch, e: { mode: SessionInteractionMode }): ModeSwitch => ({ kind: 'switching', seq: s.seq + 1, mode: e.mode })
const reset = (s: ModeSwitch): ModeSwitch => ({ kind: 'settled', seq: s.seq + 1 })

export const modeSwitchMachine = defineMachine<ModeSwitch, ModeSwitchEvent>('mode switch', {
  settled: {
    request,
    // A reply to a request a switch to another session already dropped.
    reply: (s) => s,
    fail: (s) => s,
    reset,
  },
  switching: {
    request,
    // Only the newest request settles; an older reply is dropped.
    reply: (s, e) => (e.seq === s.seq ? { kind: 'settled', seq: s.seq } : s),
    fail: (s, e) => (e.seq === s.seq ? { kind: 'settled', seq: s.seq } : s),
    reset,
  },
})

/** A switch request is out: the toggle waits. */
export function isModeSwitching(s: ModeSwitch): boolean {
  return s.kind === 'switching'
}

export function applyModeSwitch(draft: Pick<AgentStore, 'modeSwitch'>, event: ModeSwitchEvent): void {
  draft.modeSwitch = modeSwitchMachine.transition(draft.modeSwitch, event)
}
