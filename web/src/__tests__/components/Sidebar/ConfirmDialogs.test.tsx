import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import { SidebarConfirmDialogs } from '@/components/Sidebar/ConfirmDialogs'
import type { SessionResponse } from '@/api/types'

afterEach(cleanup)

const session = { id: 's1', title: 'Fix the build' } as SessionResponse
const running = { session, working: true, automations: [] as string[] }

describe('SidebarConfirmDialogs', () => {
  // A hand-built dialog let a double click on Delete chat fire twice.
  it('deletes a running session once, however fast the button is pressed', async () => {
    let finish: () => void = () => {}
    const onConfirm = mock(() => new Promise<void>((resolve) => { finish = resolve }))
    render(
      <SidebarConfirmDialogs
        deleteTarget={running}
        setDeleteTarget={() => {}}
        onConfirmSessionDelete={onConfirm}
        removeWorktreeTarget={null}
        removeWorktreePreview={null}
        setRemoveWorktreeTarget={() => {}}
        onConfirmRemoveWorktree={() => {}}
      />,
    )
    const remove = screen.getByRole('button', { name: 'Delete session' })
    fireEvent.click(remove)
    fireEvent.click(remove)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect((remove as HTMLButtonElement).disabled).toBe(true)
    await act(async () => { finish() })
  })

  it('says what the chat loses, in the chat word', () => {
    render(
      <SidebarConfirmDialogs
        deleteTarget={running}
        setDeleteTarget={() => {}}
        onConfirmSessionDelete={() => {}}
        removeWorktreeTarget={null}
        removeWorktreePreview={null}
        setRemoveWorktreeTarget={() => {}}
        onConfirmRemoveWorktree={() => {}}
      />,
    )
    expect(screen.getByText(/Deleting stops it and deletes the session's messages/)).toBeTruthy()
  })

  it('counts the automations past the third, after what a working session loses', () => {
    render(
      <SidebarConfirmDialogs
        deleteTarget={{ session, working: true, automations: ['A', 'B', 'C', 'D', 'E'] }}
        setDeleteTarget={() => {}}
        onConfirmSessionDelete={() => {}}
        removeWorktreeTarget={null}
        removeWorktreePreview={null}
        setRemoveWorktreeTarget={() => {}}
        onConfirmRemoveWorktree={() => {}}
      />,
    )
    expect(screen.getByText(/is still working\..* The automations "A", "B", "C" and 2 more run here and are deleted too\.$/)).toBeTruthy()
  })
})
