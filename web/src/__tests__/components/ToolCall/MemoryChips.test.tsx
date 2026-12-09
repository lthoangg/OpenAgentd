/**
 * A finished `memory` call's Open page and Undo: the save can be seen in
 * Settings → Memory and taken back once from the transcript.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ApiValidationError } from '@/api/client'

const undoMemoryEdit = mock(async (..._args: unknown[]) => ({ status: 'undone', path: 'preferences.md' }))
mock.module('@/api/client', () => ({ ApiValidationError, undoMemoryEdit }))

const { MemoryChips } = await import('@/components/ToolCall/MemoryChips')
const { useSettingsStore } = await import('@/stores/useSettingsStore')
const { useToastStore } = await import('@/stores/useToastStore')

afterEach(() => {
  cleanup()
  undoMemoryEdit.mockClear()
  undoMemoryEdit.mockImplementation(async () => ({ status: 'undone', path: 'preferences.md' }))
})

const saved = { kind: 'saved', page: 'preferences.md', room: '42 / 1,500 chars' } as const

describe('MemoryChips', () => {
  it('opens the page in Settings → Memory', () => {
    render(<MemoryChips outcome={saved} toolCallId="call_1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Open preferences.md in Settings' }))
    const s = useSettingsStore.getState()
    expect([s.section, s.selectedName]).toEqual(['memory', 'preferences.md'])
  })

  it('undoes the save once and says so', async () => {
    render(<MemoryChips outcome={saved} toolCallId="call_1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Undo the change to preferences.md' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Undone'))
    expect(undoMemoryEdit).toHaveBeenCalledWith('call_1')
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
  })

  it('keeps Undo after a failure the user can retry, and reads an old undo as done', async () => {
    undoMemoryEdit.mockImplementation(async () => { throw new ApiValidationError(412, 'preferences.md changed after this edit, so it was not undone.') })
    render(<MemoryChips outcome={saved} toolCallId="call_1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Undo the change to preferences.md' }))
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.title).toBe("Couldn't undo the change to preferences.md"))
    expect(screen.getByRole('button', { name: 'Undo the change to preferences.md' })).toBeTruthy()

    undoMemoryEdit.mockImplementation(async () => { throw new ApiValidationError(404, 'No memory edit to undo for this call.') })
    fireEvent.click(screen.getByRole('button', { name: 'Undo the change to preferences.md' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Undone'))
  })

  it('offers nothing for a refused save, and no Undo when nothing changed', () => {
    const { container } = render(<MemoryChips outcome={{ kind: 'refused', page: null, room: null }} toolCallId="c" />)
    expect(container.textContent).toBe('')
    cleanup()
    render(<MemoryChips outcome={{ kind: 'unchanged', page: 'user.md', room: null }} toolCallId="c" />)
    expect(screen.getByRole('button', { name: 'Open user.md in Settings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
  })
})
