/**
 * The open `memory` row: what the call changed on its page, and a result
 * only when it says more than the closed row.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { MemoryView } from '@/components/ToolCall/MemoryView'

afterEach(cleanup)

const view = (args: object, result?: string) => render(<MemoryView args={JSON.stringify(args)} result={result} onCollapse={() => {}} />)

describe('MemoryView', () => {
  it('shows a replaced line as removed then added, with no result section for a plain save', () => {
    const { container } = view({ page: 'preferences.md', text: '- Use spaces.', replaces: '- Use tabs.' }, 'Saved to preferences.md (116 / 1,500 chars).')
    expect(container.textContent).toContain('Removed: - Use tabs.')
    expect(container.textContent).toContain('Added: - Use spaces.')
    expect(container.textContent!.indexOf('- Use tabs.')).toBeLessThan(container.textContent!.indexOf('- Use spaces.'))
    expect(screen.queryByRole('button', { name: 'Collapse result' })).toBeNull()
    expect(container.textContent).not.toContain('Saved to')
  })

  it('labels a forget, a deleted page and a rewrite', () => {
    view({ action: 'forget', page: 'preferences.md', text: 'Bun' }, 'Removed from preferences.md.')
    expect(screen.getByRole('button', { name: 'Collapse removes the line holding' })).toBeTruthy()
    cleanup()
    view({ action: 'forget', page: 'projects/tv.md' }, 'Deleted projects/tv.md.')
    expect(screen.getByText('Deletes the page')).toBeTruthy()
    cleanup()
    view({ action: 'rewrite', page: 'projects/demo.md', content: '# Demo\n\n- Run with make.' })
    expect(screen.getByRole('button', { name: 'Collapse new page' })).toBeTruthy()
    expect(screen.getByText(/Run with make/)).toBeTruthy()
  })

  it('shows a note, or a refusal without its prefix', () => {
    view({ page: 'projects/tv.md', text: '- A.' }, 'Saved to projects/tv.md (9 KB).\nNote: projects/tv.md is now 9 KB.')
    expect(screen.getByText('Note: projects/tv.md is now 9 KB.')).toBeTruthy()
    cleanup()
    const { container } = view({ page: 'user.md', text: '- u' }, 'Error: Memory not saved: user.md would be 1,173 chars.')
    expect(screen.getByText('user.md would be 1,173 chars.')).toBeTruthy()
    expect(container.textContent).not.toContain('Memory not saved')
  })
})
