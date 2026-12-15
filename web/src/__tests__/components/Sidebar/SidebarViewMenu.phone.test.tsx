/**
 * On a phone View options is an action sheet with no Group by (the
 * Workspace / Status switch is on the header) and no Show details switch,
 * since a phone always shows them.
 */
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))

const { SidebarViewMenu } = await import('@/components/Sidebar/SidebarViewMenu')
const { useSidebarViewStore } = await import('@/stores/useSidebarViewStore')

afterEach(() => {
  cleanup()
  useSidebarViewStore.getState().reset()
})

describe('SidebarViewMenu on a phone', () => {
  it('has no Group by and no Show details switch', () => {
    render(<SidebarViewMenu at={{ x: 0, y: 0 }} onDismiss={() => {}} />)
    const sheet = document.querySelector<HTMLElement>('[data-action-sheet]')!
    expect(within(sheet).queryByRole('radiogroup')).toBeNull()

    expect(within(sheet).queryByRole('switch', { name: 'Show details' })).toBeNull()
  })

  it('resets and closes from its action row', () => {
    const onDismiss = mock(() => {})
    render(<SidebarViewMenu at={{ x: 0, y: 0 }} onDismiss={onDismiss} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }))
    expect(onDismiss).toHaveBeenCalled()
  })
})
