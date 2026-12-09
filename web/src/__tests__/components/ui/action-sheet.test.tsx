/**
 * ActionSheet: every phone menu's sheet. Beside plain actions it carries
 * pick-one rows and toggles under a section label, and free content above
 * the rows (a segmented control), so no phone menu builds its own sheet.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { ActionSheet } from '@/components/ui/action-sheet'

afterEach(cleanup)

describe('ActionSheet', () => {
  it('runs an action and closes', () => {
    const onClose = mock(() => {})
    const run = mock(() => {})
    render(<ActionSheet open onClose={onClose} title="Fix login" items={[{ id: 'rename', label: 'Rename', run }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('groups pick-one rows under their section label, the chosen one checked', () => {
    render(
      <ActionSheet
        open
        onClose={() => {}}
        title="Worktrees"
        items={[
          { id: 'all', label: 'Workspace and worktrees', role: 'radio', checked: false, section: 'Show', run: () => {} },
          { id: 'main', label: 'Main workspace', role: 'radio', checked: true, run: () => {} },
          { id: 'create', label: 'Create worktree…', separatorBefore: true, run: () => {} },
        ]}
      />,
    )
    const group = screen.getByRole('radiogroup', { name: 'Show' })
    expect(within(group).getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true'])
    // The action after the separator is not in the group.
    expect(within(group).queryByRole('button', { name: 'Create worktree…' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Create worktree…' })).toBeTruthy()
  })

  it('keeps the sheet open for a toggle that says keepOpen, and marks it checked', () => {
    const onClose = mock(() => {})
    const run = mock(() => {})
    render(
      <ActionSheet
        open
        onClose={onClose}
        title="api"
        items={[{ id: 'g1', label: 'Work', role: 'checkbox', checked: true, keepOpen: true, section: 'Groups', run }]}
      />,
    )
    const toggle = screen.getByRole('checkbox', { name: 'Work' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(run).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('shows free content above the rows', () => {
    render(
      <ActionSheet open onClose={() => {}} title="View options" items={[{ id: 'reset', label: 'Reset to defaults', run: () => {} }]}>
        <p>Group by</p>
      </ActionSheet>,
    )
    const sheet = document.querySelector<HTMLElement>('[data-action-sheet]')!
    const text = sheet.textContent ?? ''
    expect(text.indexOf('Group by')).toBeGreaterThan(-1)
    expect(text.indexOf('Group by')).toBeLessThan(text.indexOf('Reset to defaults'))
  })

  it("shows a row's own content right under it, outside the button", () => {
    render(
      <ActionSheet
        open
        onClose={() => {}}
        title="Approve the plan"
        items={[
          { id: 'approve', label: 'Approve', run: () => {} },
          { id: 'keep', label: 'Approve and keep going', after: <label>Turns<input aria-label="Turns" /></label>, run: () => {} },
          { id: 'last', label: 'Reply in chat', run: () => {} },
        ]}
      />,
    )
    const field = screen.getByLabelText('Turns')
    expect(field.closest('button')).toBeNull()
    const text = document.querySelector('[data-action-sheet]')?.textContent ?? ''
    expect(text.indexOf('Approve and keep going')).toBeLessThan(text.indexOf('Turns'))
    expect(text.indexOf('Turns')).toBeLessThan(text.indexOf('Reply in chat'))
  })
})
