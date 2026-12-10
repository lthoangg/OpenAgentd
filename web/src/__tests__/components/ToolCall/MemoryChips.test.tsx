/**
 * A finished `memory` call's Open page: the save can be seen in
 * Settings → Memory. There is no Undo.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { MemoryChips } from '@/components/ToolCall/MemoryChips'
import { useSettingsStore } from '@/stores/useSettingsStore'

afterEach(cleanup)

const saved = { kind: 'saved', page: 'preferences.md', room: '42 / 1,500 chars' } as const

describe('MemoryChips', () => {
  it('opens the page in Settings → Memory, with no Undo', () => {
    render(<MemoryChips outcome={saved} />)
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open preferences.md in Settings' }))
    const s = useSettingsStore.getState()
    expect([s.section, s.selectedName]).toEqual(['memory', 'preferences.md'])
  })

  it('offers nothing for a refused save or a deleted page', () => {
    const { container } = render(<MemoryChips outcome={{ kind: 'refused', page: null, room: null }} />)
    expect(container.textContent).toBe('')
    cleanup()
    const deleted = render(<MemoryChips outcome={{ kind: 'deleted', page: 'projects/tv.md', room: null }} />)
    expect(deleted.container.textContent).toBe('')
    cleanup()
    render(<MemoryChips outcome={{ kind: 'unchanged', page: 'user.md', room: null }} />)
    expect(screen.getByRole('button', { name: 'Open user.md in Settings' })).toBeTruthy()
  })
})
