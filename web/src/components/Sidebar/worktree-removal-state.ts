import { defineMachine } from '@/utils/machine'

/**
 * One worktree's removal from the sidebar (``useWorktreeActions``). Each
 * directory has its own; the sidebar holds them in a map by directory
 * (``Removals``), where ``none`` is an absent key, so two removals at once
 * do not overwrite each other.
 *
 * - ``removing``: the server is deleting it (its repository's chip spins).
 * - ``removed``: deleted; the rows keep it hidden while a stale tree may
 *   still list it.
 * - ``gone``: a tree without it was seen, so a tree that lists it again is
 *   no stale answer: the path is back.
 */
export type WorktreeRemoval = { kind: 'none' } | { kind: 'removing' } | { kind: 'removed' } | { kind: 'gone' }

export type WorktreeRemovalEvent =
  | { type: 'start' }
  /** Deleted from disk. */
  | { type: 'done' }
  /** The removal failed, or there was nothing to remove. */
  | { type: 'fail' }
  /** The workspace tree no longer lists the directory. */
  | { type: 'absent' }
  /** The workspace tree lists the directory. */
  | { type: 'listed' }
  /** A worktree was created at this directory. */
  | { type: 'reappear' }

export const NO_REMOVAL: WorktreeRemoval = { kind: 'none' }

export const worktreeRemovalMachine = defineMachine<WorktreeRemoval, WorktreeRemovalEvent>('worktree removal', {
  none: {
    start: () => ({ kind: 'removing' }),
    // A created worktree's path that was never removed: nothing to clear.
    reappear: (s) => s,
  },
  removing: {
    // Delete pressed again while it runs: one removal.
    start: (s) => s,
    done: () => ({ kind: 'removed' }),
    fail: () => NO_REMOVAL,
  },
  removed: {
    absent: () => ({ kind: 'gone' }),
    // A tree fetched before the removal still lists it: stays hidden.
    listed: (s) => s,
    reappear: () => NO_REMOVAL,
  },
  gone: {
    listed: () => NO_REMOVAL,
    absent: (s) => s,
    reappear: () => NO_REMOVAL,
  },
})

/** The removals by worktree directory; a directory with none has no key. */
export type Removals = Readonly<Record<string, WorktreeRemoval>>

export type RemovalsEvent = WorktreeRemovalEvent & { directory: string }

export const NO_REMOVALS: Removals = {}

/** Moves one directory's removal; a removal that ended leaves the map. */
export function removalsStep(removals: Removals, event: RemovalsEvent): Removals {
  const current = removals[event.directory] ?? NO_REMOVAL
  const next = worktreeRemovalMachine.transition(current, event)
  if (next === current) return removals
  if (next.kind === 'none') {
    const { [event.directory]: _ended, ...rest } = removals
    return rest
  }
  return { ...removals, [event.directory]: next }
}

/** Whether ``directory`` is being deleted now. */
export const isRemoving = (removals: Removals, directory: string): boolean => removals[directory]?.kind === 'removing'

/** Deleted worktrees the rows keep hidden (a stale tree may still list them). */
export function removedPaths(removals: Removals): Set<string> {
  return new Set(Object.entries(removals).filter(([, r]) => r.kind === 'removed' || r.kind === 'gone').map(([dir]) => dir))
}

/** What the tree shows about the deleted directories, as events to send. */
export function observeTree(removals: Removals, isListed: (directory: string) => boolean): RemovalsEvent[] {
  const events: RemovalsEvent[] = []
  for (const [directory, removal] of Object.entries(removals)) {
    if (removal.kind === 'removed' && !isListed(directory)) events.push({ directory, type: 'absent' })
    if (removal.kind === 'gone' && isListed(directory)) events.push({ directory, type: 'listed' })
  }
  return events
}
