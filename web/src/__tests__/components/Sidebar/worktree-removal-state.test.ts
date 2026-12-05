import { describe, expect, it } from 'bun:test'
import { IllegalTransition } from '@/utils/machine'
import {
  NO_REMOVAL,
  NO_REMOVALS,
  isRemoving,
  observeTree,
  removalsStep,
  removedPaths,
  worktreeRemovalMachine,
  type WorktreeRemoval,
  type WorktreeRemovalEvent,
} from '@/components/Sidebar/worktree-removal-state'

const STATES: WorktreeRemoval[] = [NO_REMOVAL, { kind: 'removing' }, { kind: 'removed' }, { kind: 'gone' }]
const EVENTS: WorktreeRemovalEvent[] = [
  { type: 'start' },
  { type: 'done' },
  { type: 'fail' },
  { type: 'absent' },
  { type: 'listed' },
  { type: 'reappear' },
]

describe('worktree removal', () => {
  it('rejects every move the table does not list', () => {
    const listed = new Set(worktreeRemovalMachine.moves().map(([s, e]) => `${s}/${e}`))
    let rejected = 0
    for (const state of STATES) {
      for (const event of EVENTS) {
        if (listed.has(`${state.kind}/${event.type}`)) continue
        expect(() => worktreeRemovalMachine.transition(state, event)).toThrow(IllegalTransition)
        rejected++
      }
    }
    expect(rejected).toBe(13)
  })

  it('walks a removal through removing and removed to gone', () => {
    let removals = removalsStep(NO_REMOVALS, { directory: '/wt/a', type: 'start' })
    expect(isRemoving(removals, '/wt/a')).toBe(true)
    removals = removalsStep(removals, { directory: '/wt/a', type: 'done' })
    expect(isRemoving(removals, '/wt/a')).toBe(false)
    expect([...removedPaths(removals)]).toEqual(['/wt/a'])
    removals = removalsStep(removals, { directory: '/wt/a', type: 'absent' })
    expect(removals['/wt/a']).toEqual({ kind: 'gone' })
    expect([...removedPaths(removals)]).toEqual(['/wt/a'])
  })

  it('keeps two removals apart', () => {
    let removals = removalsStep(NO_REMOVALS, { directory: '/wt/a', type: 'start' })
    removals = removalsStep(removals, { directory: '/wt/b', type: 'start' })
    removals = removalsStep(removals, { directory: '/wt/a', type: 'done' })
    expect(isRemoving(removals, '/wt/a')).toBe(false)
    expect(isRemoving(removals, '/wt/b')).toBe(true)
  })

  it('clears a removal that failed: nothing stays hidden', () => {
    let removals = removalsStep(NO_REMOVALS, { directory: '/wt/a', type: 'start' })
    removals = removalsStep(removals, { directory: '/wt/a', type: 'fail' })
    expect(removals).toEqual({})
  })

  it('clears a path that reappears: in the tree after it was seen gone, or created again', () => {
    const gone = { '/wt/a': { kind: 'gone' } } as const
    expect(removalsStep(gone, { directory: '/wt/a', type: 'listed' })).toEqual({})
    expect(removalsStep({ '/wt/a': { kind: 'removed' } }, { directory: '/wt/a', type: 'reappear' })).toEqual({})
    // A path never removed: the map stays as it was.
    expect(removalsStep(NO_REMOVALS, { directory: '/wt/new', type: 'reappear' })).toBe(NO_REMOVALS)
  })

  it('hides a removed worktree a stale tree still lists, and sees the path gone and back', () => {
    const removed = { '/wt/a': { kind: 'removed' } } as const
    // Stale tree: still listed, nothing happens.
    expect(observeTree(removed, () => true)).toEqual([])
    expect(observeTree(removed, () => false)).toEqual([{ directory: '/wt/a', type: 'absent' }])
    expect(observeTree({ '/wt/a': { kind: 'gone' } }, () => false)).toEqual([])
    expect(observeTree({ '/wt/a': { kind: 'gone' } }, () => true)).toEqual([{ directory: '/wt/a', type: 'listed' }])
  })
})
