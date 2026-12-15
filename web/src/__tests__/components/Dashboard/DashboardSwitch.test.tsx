/**
 * The title bar's Dashboard | Session switch and ⌘E: each flips between the
 * Dashboard and the chat under it (a session or a new-session draft); with
 * none opened the Session half is not there and ⌘E stays on the Dashboard.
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
const session = { sessionId: 's1' }

beforeEach(() => {
  _resetKeyboardForTests()
  navigate.mockClear()
})
afterEach(cleanup)

describe('Dashboard | session switch', () => {
  it('goes back to the last session from the Dashboard, by a click or ⌘E', () => {
    render(<DashboardSwitch view="dashboard" chat={session} />)
    expect(screen.getByRole('radio', { name: 'Dashboard' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('radio', { name: 'Session' }))
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([
      { to: '/$sessionId', params: { sessionId: 's1' } },
      { to: '/$sessionId', params: { sessionId: 's1' } },
    ])
  })

  it('goes back to a new-session draft, in its workspace', () => {
    render(<DashboardSwitch view="dashboard" chat={{ draft: '/r/oad' }} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Session' }))
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([
      { to: '/', search: { workspace: '/r/oad' } },
      { to: '/', search: { workspace: '/r/oad' } },
    ])
  })

  it('goes to the Dashboard from a session, and binds no ⌘E where told not to', () => {
    render(<DashboardSwitch view="session" chat={session} />)
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([{ to: '/dashboard' }])
    cleanup()
    navigate.mockClear()
    render(<DashboardSwitch view="session" chat={session} shortcut={false} />)
    pressE()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('hides the Session half and does nothing on ⌘E before a chat was opened', () => {
    render(<DashboardSwitch view="dashboard" chat={null} />)
    expect(screen.getAllByRole('radio').map((r) => r.textContent)).toEqual(['Dashboard'])
    pressE()
    expect(navigate).not.toHaveBeenCalled()
  })
})
