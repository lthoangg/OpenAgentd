/**
 * Vim mode's pending prefix (``web/src/AGENTS.md`` → State machines).
 *
 * ``idle`` waits for a key. Pressing a prefix key (``g``, ``w`` or the
 * leader) moves to ``pending`` holding that key; ``path`` is the group keys
 * opened below it in the leader menu (empty after a direct ``g`` or ``w``).
 * A second key either completes an entry from the key table (``complete``),
 * opens another group level (``open``), goes back one level (``back``), or
 * ends the wait (``end``) and acts as itself. Backspace at the top level goes
 * up to idle. There is no timer: the wait lasts until a key or focus leaving
 * the app ends it. A held first key repeats without leaving the wait.
 *
 * The state is held in ``lib/keyboard/vim-prefix.ts`` and changed only
 * there, through ``vimPrefixMachine.transition``.
 */
import { defineMachine } from '@/utils/machine'

export type VimPrefix =
  | { kind: 'idle' }
  | { kind: 'pending'; first: string; path: readonly string[] }

export type VimPrefixEvent =
  /** A prefix key was pressed while idle. */
  | { type: 'begin'; first: string }
  /** A group key opened the next level of the leader menu. */
  | { type: 'open'; key: string }
  /** Backspace went up one level; from the top level it ends the wait. */
  | { type: 'back' }
  /** The next key matched an entry in the key table. */
  | { type: 'complete' }
  /** Escape or any other key that is not a continuation. */
  | { type: 'end' }
  /** The first key is held down: keep waiting, run nothing. */
  | { type: 'repeat' }
  /** Vim mode was turned off or uninstalled. */
  | { type: 'reset' }

export const VIM_PREFIX_IDLE: VimPrefix = { kind: 'idle' }

const waiting = (first: string, path: readonly string[] = []): VimPrefix => ({ kind: 'pending', first, path })

export const vimPrefixMachine = defineMachine<VimPrefix, VimPrefixEvent>('vim prefix', {
  idle: {
    begin: (_state, event) => waiting(event.first),
    // A stray reset while idle changes nothing.
    reset: (state) => state,
  },
  pending: {
    open: (state, event) => waiting(state.first, [...state.path, event.key]),
    back: (state) => (state.path.length > 0 ? waiting(state.first, state.path.slice(0, -1)) : VIM_PREFIX_IDLE),
    complete: () => VIM_PREFIX_IDLE,
    end: () => VIM_PREFIX_IDLE,
    repeat: (state) => state,
    reset: () => VIM_PREFIX_IDLE,
  },
})

/** The prefix key a wait holds, or null when idle. */
export const pendingPrefix = (state: VimPrefix): string | null => (state.kind === 'pending' ? state.first : null)
