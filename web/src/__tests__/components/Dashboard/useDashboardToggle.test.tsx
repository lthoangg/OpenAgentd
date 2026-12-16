/**
 * ⌘E flips between the Dashboard and the chat under it (a session or a
 * new-session draft); with none opened it stays on the Dashboard.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

const navigate = mock(async (_to: unknown) => {})
mock.module('@tanstack/react-router', () => ({ useNavigate: () => navigate }))

import { getPlatform } from '@/hooks/use-platform'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'
import { useDashboardToggle, type ChatTarget } from '@/components/Dashboard/useDashboardToggle'

const MOD = getPlatform().os === 'macos' ? { metaKey: true } : { ctrlKey: true }
const pressE = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', code: 'KeyE', bubbles: true, cancelable: true, ...MOD }))

function Host(props: { view: 'dashboard' | 'session'; chat: ChatTarget | null; enabled?: boolean }) {
  useDashboardToggle(props)
  return null
}

beforeEach(() => {
  _resetKeyboardForTests()
  navigate.mockClear()
})
afterEach(cleanup)

describe('⌘E between the Dashboard and the chat', () => {
  it('goes back to the last session from the Dashboard', () => {
    render(<Host view="dashboard" chat={{ sessionId: 's1' }} />)
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([{ to: '/$sessionId', params: { sessionId: 's1' } }])
  })

  it('goes back to a new-session draft, in its workspace', () => {
    render(<Host view="dashboard" chat={{ draft: '/r/oad' }} />)
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([{ to: '/', search: { workspace: '/r/oad' } }])
  })

  it('goes to the Dashboard from a session, and binds nothing when disabled', () => {
    render(<Host view="session" chat={{ sessionId: 's1' }} />)
    pressE()
    expect(navigate.mock.calls.map(([to]) => to)).toEqual([{ to: '/dashboard' }])
    cleanup()
    navigate.mockClear()
    render(<Host view="session" chat={{ sessionId: 's1' }} enabled={false} />)
    pressE()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('does nothing from the Dashboard before a chat was opened', () => {
    render(<Host view="dashboard" chat={null} />)
    pressE()
    expect(navigate).not.toHaveBeenCalled()
  })
})
