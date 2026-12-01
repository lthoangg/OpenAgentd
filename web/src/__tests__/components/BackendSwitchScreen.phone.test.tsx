/**
 * On a phone, "Switching to …" is the app's own waiting screen (the one the
 * launch and the reload after the switch show), not a logo.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))

import { BackendSwitchScreen } from '@/components/BackendSwitchScreen'
import { beginBackendSwitch, useBackendSwitchStore } from '@/stores/useBackendSwitchStore'

afterEach(() => {
  cleanup()
  useBackendSwitchStore.setState({ target: null, committing: false })
  window.sessionStorage.clear()
})

describe('BackendSwitchScreen on a phone', () => {
  it('draws the app-shaped screen with where it is going and Back', () => {
    render(<BackendSwitchScreen />)
    act(() => { beginBackendSwitch({ name: 'Mac mini', detail: 'Your computer' }) })

    const status = screen.getByRole('status', { name: 'Switching to Mac mini' })
    expect(status.hasAttribute('data-phone-shell-skeleton')).toBe(true)
    expect(status.textContent).toContain('Switching to Mac mini…')
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(useBackendSwitchStore.getState().target).toBeNull()
  })
})
