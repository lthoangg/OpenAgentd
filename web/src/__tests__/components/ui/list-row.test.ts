import { describe, expect, it } from 'bun:test'
import { ROW_ACTION, listRowClass, listRowSurface } from '@/components/ui/list-row'

describe('list row press feedback', () => {
  it('darkens a row the moment a finger presses it', () => {
    expect(listRowSurface().split(' ')).toContain('pointer-coarse:active:bg-(--bg-key)')
    expect(listRowClass()).toContain('pointer-coarse:active:bg-(--bg-key)')
  })

  it('gives a row action its own press wash on touch', () => {
    expect(ROW_ACTION.split(' ')).toContain('pointer-coarse:active:bg-(--bg-key)')
  })

  it('hovers with the one quiet wash and marks the current row with the full keycap wash', () => {
    expect(listRowSurface().split(' ')).toContain('hover:bg-(--color-fill-hover)')
    // A mouse press does not flash the row; only coarse pointers get :active.
    expect(listRowSurface().split(' ').filter((c) => c.startsWith('active:'))).toEqual([])
    expect(listRowSurface(true)).toBe('bg-(--bg-key)')
  })
})
