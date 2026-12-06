import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WorkspacePicker } from '@/components/NewSession/WorkspacePicker'
import { resetHoverIntent } from '@/hooks/use-hover-intent'

afterEach(() => {
  cleanup()
  resetHoverIntent()
})

describe('WorkspacePicker empty filter', () => {
  it('says "No project matches" as plain text, and still offers Open workspace…', async () => {
    const user = userEvent.setup()
    render(
      <WorkspacePicker
        workspace="/work/app"
        label="app"
        isChat={false}
        chat={null}
        repositories={[{ path: '/work/app', name: 'app', worktrees: [] }]}
        onSelect={() => {}}
        onOpenFolder={() => {}}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Project: app. Change project' }))
    fireEvent.change(await screen.findByRole('combobox', { name: 'Filter projects' }), { target: { value: 'zzz' } })

    const list = screen.getByRole('listbox', { name: 'Projects' })
    // Sentence case, no trailing period, at row scale.
    const title = within(list).getByText('No project matches')
    expect(title.querySelector('svg')).toBeNull()
    expect(within(list).getByRole('option', { name: 'Open workspace…' })).toBeTruthy()
  })
})
