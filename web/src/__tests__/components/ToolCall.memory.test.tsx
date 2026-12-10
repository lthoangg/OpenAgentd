/**
 * A `memory` row says what the call does to which page, offers Open page
 * (no Undo), and opens to what it changed (`MemoryView`).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { ToolCall } from '@/components/ToolCall'
import { getToolDisplay } from '@/components/ToolCall/display'

afterEach(cleanup)

describe('memory tool row', () => {
  it('names the action and the page, reading a missing action as a save', () => {
    expect(getToolDisplay('memory', JSON.stringify({ action: 'save', page: 'preferences.md', text: '- A.' })).headerTitle).toBe('save preferences.md')
    expect(getToolDisplay('memory', JSON.stringify({ page: 'user.md', text: '- Name: Hoang' })).headerTitle).toBe('save user.md')
    expect(getToolDisplay('memory', JSON.stringify({ action: 'rewrite', page: 'projects/tv.md', content: '# TV' })).headerTitle).toBe('rewrite projects/tv.md')
  })

  it('offers Open page, no Undo, and opens to the replaced and added lines without repeating the result', () => {
    const args = JSON.stringify({ page: 'preferences.md', text: '- Use spaces.', replaces: '- Use tabs.' })
    const { container } = render(<ToolCall name="memory" args={args} done result="Saved to preferences.md (116 / 1,500 chars)." toolCallId="call_1" />)
    expect(screen.getByRole('button', { name: 'Open preferences.md in Settings' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand memory details' }))
    expect(container.textContent).toContain('Removed: - Use tabs.')
    expect(container.textContent).toContain('Added: - Use spaces.')
    expect(screen.queryByRole('button', { name: 'Collapse arguments' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Collapse result' })).toBeNull()
  })
})
