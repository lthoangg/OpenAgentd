/**
 * The one field holding Vim mode's pending-prefix state, changed only by
 * moving the machine from ``vim-prefix-state.ts``. Listeners let the
 * next-keys strip redraw whenever the wait opens, changes level or ends.
 */
import { VIM_PREFIX_IDLE, vimPrefixMachine, type VimPrefix, type VimPrefixEvent } from './vim-prefix-state'

let vimPrefix = VIM_PREFIX_IDLE
type Listener = (state: VimPrefix) => void
const listeners = new Set<Listener>()

function move(event: VimPrefixEvent): void {
  if (!vimPrefixMachine.can(vimPrefix, event)) return
  vimPrefix = vimPrefixMachine.transition(vimPrefix, event)
  for (const listener of [...listeners]) listener(vimPrefix)
}

/** Redraw when the pending prefix changes; returns the cleanup. */
export function subscribeVimPrefix(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** The prefix key the mode waits after, or null. */
export function pendingVimPrefix(): string | null {
  return vimPrefix.kind === 'pending' ? vimPrefix.first : null
}

/** The group keys opened below the prefix, in order; empty when idle or at the top. */
export function pendingVimPrefixPath(): readonly string[] {
  return vimPrefix.kind === 'pending' ? vimPrefix.path : []
}

/** A prefix key (g, w, leader) was pressed while no wait was open. */
export function beginVimPrefix(first: string): void {
  if (vimPrefix.kind === 'pending') move({ type: 'end' })
  move({ type: 'begin', first })
}

/** A group key opened the next level of the leader menu. */
export function openVimPrefix(key: string): void {
  if (vimPrefix.kind === 'pending') move({ type: 'open', key })
}

/** Backspace went up one level; from the top level it ends the wait. */
export function backVimPrefix(): void {
  if (vimPrefix.kind === 'pending') move({ type: 'back' })
}

/** The next key matched an entry in the table. */
export function completeVimPrefix(): void {
  if (vimPrefix.kind === 'pending') move({ type: 'complete' })
}

/** Escape or another key ended the wait. */
export function endVimPrefix(): void {
  if (vimPrefix.kind === 'pending') move({ type: 'end' })
}

/** The first key is held down: consume the repeat and keep waiting. */
export function repeatVimPrefix(): void {
  if (vimPrefix.kind === 'pending') move({ type: 'repeat' })
}

/** Mode off, gate uninstalled, or a test reset. */
export function resetVimPrefix(): void {
  move({ type: 'reset' })
}
