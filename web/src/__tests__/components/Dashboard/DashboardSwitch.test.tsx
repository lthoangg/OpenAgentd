/**
 * The title bar's Dashboard | session switch and ⌘E: each flips between the
 * Dashboard and the last session opened; with none opened the session half
 * is not there and ⌘E stays on the Dashboard.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const navigate = mock(async (_to: unknown) => {})
mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import { getPlatform } from '@/hooks/use-platform'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { DashboardSwitch } from '@/components/Dashboard/DashboardSwitch'

const MOD = getPlatform().os === 'macos' ? { metaKey: true } : { ctrlKey: true }
const pressE = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', bubbles: true, cancelable: true, ...MOD }))
const session = { id: 's1', title: 'Provider sweep' }

beforeEach(() => {
  _resetKeyboardForTests()
  navigate.mockClear()
})
afterEach(cleanup)

describe('Dashboard | session switch', () => {
  it('goes back to the last session from the Dashboard, by a click or ⌘E', () => {
    render(<DashboardSwitch view="dashboard" session={session} />)
    expect(screen.getByRole('radio', { name: 'Dashboard' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Provider sweep' }))
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([
      { to: '/$sessionId', params: { sessionId: 's1' } },
      { to: '/$sessionId', params: { sessionId: 's1' } },
    ])
  })

  it('goes to the Dashboard from a session, and binds no ⌘E where told not to', () => {
    render(<DashboardSwitch view="session" session={session} />)
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([{ to: '/dashboard' }])
    cleanup()
    navigate.mockClear()
    render(<DashboardSwitch view="session" session={session} shortcut={false} />)
    pressE()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('hides the session half and does nothing on ⌘E before a session was opened', () => {
    render(<DashboardSwitch view="dashboard" session={null} />)
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Dashboard'])
    pressE()
    expect(navigate).not.toHaveBeenCalled()
  })
})
