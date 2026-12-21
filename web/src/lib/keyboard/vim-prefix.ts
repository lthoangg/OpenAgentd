/**
 * The one field holding Vim mode's pending-prefix state, changed only by
 * moving the machine from ``vim-prefix-state.ts``.
 */
import { VIM_PREFIX_IDLE, vimPrefixMachine, type VimPrefixEvent } from './vim-prefix-state'

let vimPrefix = VIM_PREFIX_IDLE

function move(event: VimPrefixEvent): void {
  if (!vimPrefixMachine.can(vimPrefix, event)) return
  vimPrefix = vimPrefixMachine.transition(vimPrefix, event)
}

/** The prefix key the mode waits after, or null. */
export function pendingVimPrefix(): string | null {
  return vimPrefix.kind === 'pending' ? vimPrefix.first : null
}

/** A prefix key (g, w, leader) was pressed while no wait was open. */
export function beginVimPrefix(first: string): void {
  if (vimPrefix.kind === 'pending') move({ type: 'end' })
  move({ type: 'begin', first })
}

/** The second key matched a two-key entry in the table. */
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
