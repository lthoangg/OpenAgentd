/**
 * Vim mode's pending prefix (``web/src/AGENTS.md`` → State machines).
 *
 * ``idle`` waits for a key. Pressing a prefix key (``g``, ``w`` or the
 * leader) moves to ``pending`` holding that key. A second key either
 * completes a two-key entry from the key table (``complete``), or ends the
 * wait (``end``) and acts as itself. There is no timer: the wait lasts
 * until a key or focus leaving the app ends it. A held first key repeats
 * without leaving the wait.
 *
 * The state is held in ``lib/keyboard/vim-prefix.ts`` and changed only
 * there, through ``vimPrefixMachine.transition``.
 */
import { defineMachine } from '@/utils/machine'

export type VimPrefix = { kind: 'idle' } | { kind: 'pending'; first: string }

export type VimPrefixEvent =
  /** A prefix key was pressed while idle. */
  | { type: 'begin'; first: string }
  /** The second key matched a two-key entry in the key table. */
  | { type: 'complete' }
  /** Escape or any other key that is not a continuation. */
  | { type: 'end' }
  /** The first key is held down: keep waiting, run nothing. */
  | { type: 'repeat' }
  /** Vim mode was turned off or uninstalled. */
  | { type: 'reset' }

export const VIM_PREFIX_IDLE: VimPrefix = { kind: 'idle' }

const waiting = (first: string): VimPrefix => ({ kind: 'pending', first })

export const vimPrefixMachine = defineMachine<VimPrefix, VimPrefixEvent>('vim prefix', {
  idle: {
    begin: (_state, event) => waiting(event.first),
    // A stray reset while idle changes nothing.
    reset: (state) => state,
  },
  pending: {
    complete: () => VIM_PREFIX_IDLE,
    end: () => VIM_PREFIX_IDLE,
    repeat: (state) => state,
    reset: () => VIM_PREFIX_IDLE,
  },
})

/** The prefix key a wait holds, or null when idle. */
export const pendingPrefix = (state: VimPrefix): string | null => (state.kind === 'pending' ? state.first : null)
