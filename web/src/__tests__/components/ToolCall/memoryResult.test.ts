/**
 * A `memory` call's result as the closed row reads it; the texts are the
 * ones `appv3_memory::edit::apply` writes.
 */
import { describe, expect, it } from 'bun:test'

import { memoryChange, memoryResultDetail, memoryRoom, memoryShowsDetails, memorySummary, parseMemoryResult } from '@/components/ToolCall/memoryResult'

describe('parseMemoryResult', () => {
  it('reads a save with its room, a removal, a deleted page and no change', () => {
    const saved = parseMemoryResult('Saved to preferences.md (412 / 1,500 chars).')
    expect(saved).toEqual({ kind: 'saved', page: 'preferences.md', room: '412 / 1,500 chars' })
    expect([memorySummary(saved!), memoryRoom(saved!)]).toEqual(['saved', '412 / 1,500'])
    expect(parseMemoryResult('Saved to projects/tv.md (2 KB).\nNote: projects/tv.md is now 9 KB.')).toEqual({ kind: 'saved', page: 'projects/tv.md', room: '2 KB' })
    expect(parseMemoryResult('Removed from user.md.')).toEqual({ kind: 'removed', page: 'user.md', room: null })
    expect(parseMemoryResult('Deleted projects/tv.md.')).toEqual({ kind: 'deleted', page: 'projects/tv.md', room: null })
    expect(parseMemoryResult('Already in user.md; nothing changed.')).toEqual({ kind: 'unchanged', page: 'user.md', room: null })
  })

  it('reads a refusal as not saved, and anything else as nothing', () => {
    const refused = parseMemoryResult('Error: Memory not saved: user.md would be 1,020 chars, and each session shows only the first 1,000.')
    expect(refused?.kind).toBe('refused')
    expect(memorySummary(refused!)).toBe('not saved')
    expect(parseMemoryResult('Error: `replaces` was not found in user.md')).toBeNull()
    expect(parseMemoryResult(undefined)).toBeNull()
  })
})

describe('memoryChange', () => {
  it('reads lines out and in, a deleted page and a rewrite', () => {
    expect(memoryChange({ page: 'p.md', text: '- A.\r\n- B.\n' })).toEqual({ kind: 'lines', action: 'save', removed: [], added: ['- A.', '- B.'] })
    expect(memoryChange({ page: 'p.md', text: '- Spaces.', replaces: '- Tabs.' })).toEqual({ kind: 'lines', action: 'save', removed: ['- Tabs.'], added: ['- Spaces.'] })
    expect(memoryChange({ action: 'forget', page: 'p.md', text: 'Bun' })).toEqual({ kind: 'lines', action: 'forget', removed: ['Bun'], added: [] })
    expect(memoryChange({ action: 'forget', page: 'p.md' })).toEqual({ kind: 'delete-page' })
    expect(memoryChange({ action: 'rewrite', page: 'p.md', content: '# P\n\n- A.' })).toEqual({ kind: 'page', content: '# P\n\n- A.' })
    expect(memoryChange({ page: 'p.md' })).toBeNull()
  })
})

describe('memoryResultDetail', () => {
  it('keeps only what the closed row does not say', () => {
    expect(memoryResultDetail('Saved to preferences.md (412 / 1,500 chars).')).toBeNull()
    expect(memoryResultDetail('Saved to projects/tv.md (9 KB).\nNote: projects/tv.md is now 9 KB.')).toBe('Note: projects/tv.md is now 9 KB.')
    expect(memoryResultDetail('Error: Memory not saved: user.md would be 1,020 chars.')).toBe('user.md would be 1,020 chars.')
    expect(memoryResultDetail('Error: `replaces` was not found in user.md')).toBe('Error: `replaces` was not found in user.md')
    expect(memoryResultDetail(undefined)).toBeNull()
  })

  it('says whether the open row has anything to show', () => {
    expect(memoryShowsDetails('{"page":"p.md","text":"- A."}', 'Saved to p.md (1 KB).')).toBe(true)
    expect(memoryShowsDetails('{"page":"p.md"}', 'Saved to p.md (1 KB).')).toBe(false)
  })
})
