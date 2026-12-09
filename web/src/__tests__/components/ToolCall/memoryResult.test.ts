/**
 * A `memory` call's result as the closed row reads it; the texts are the
 * ones `appv3_memory::edit::apply` writes.
 */
import { describe, expect, it } from 'bun:test'

import { memoryRoom, memorySummary, memoryUndoable, parseMemoryResult } from '@/components/ToolCall/memoryResult'

describe('parseMemoryResult', () => {
  it('reads a save with its room, a removal, a deleted page and no change', () => {
    const saved = parseMemoryResult('Saved to preferences.md (412 / 1,500 chars).')
    expect(saved).toEqual({ kind: 'saved', page: 'preferences.md', room: '412 / 1,500 chars' })
    expect([memorySummary(saved!), memoryRoom(saved!)]).toEqual(['saved', '412 / 1,500'])
    expect(parseMemoryResult('Saved to projects/tv.md (2 KB).\nNote: projects/tv.md is now 9 KB.')).toEqual({ kind: 'saved', page: 'projects/tv.md', room: '2 KB' })
    expect(parseMemoryResult('Removed from user.md.')).toEqual({ kind: 'removed', page: 'user.md', room: null })
    expect(parseMemoryResult('Deleted projects/tv.md.')).toEqual({ kind: 'deleted', page: 'projects/tv.md', room: null })
    const same = parseMemoryResult('Already in user.md; nothing changed.')
    expect(same).toEqual({ kind: 'unchanged', page: 'user.md', room: null })
    expect(memoryUndoable(same!)).toBe(false)
  })

  it('reads a refusal as not saved, and anything else as nothing', () => {
    const refused = parseMemoryResult('Error: Memory not saved: user.md would be 1,020 chars, and each session shows only the first 1,000.')
    expect(refused?.kind).toBe('refused')
    expect(memorySummary(refused!)).toBe('not saved')
    expect(parseMemoryResult('Error: `replaces` was not found in user.md')).toBeNull()
    expect(parseMemoryResult(undefined)).toBeNull()
  })
})
