/** On a phone the /onboard form is a bottom sheet with the buttons stacked, Send on top. */
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const sendMessage = mock(async (..._args: unknown[]) => {})
mock.module('@/stores/useAgentStore', () => ({
  useAgentStore: {
    getState: () => ({ sendMessage, sessionModel: '', sessionThinkingLevel: '', sessionFastMode: false }),
  },
}))
mock.module('@/hooks/use-is-phone', () => ({ useIsPhone: () => true }))

const { OnboardForm } = await import('@/components/onboard/OnboardForm')
const { useOnboardStore } = await import('@/stores/useOnboardStore')

beforeEach(() => {
  sendMessage.mockClear()
  useOnboardStore.setState({ open: true })
})
afterEach(cleanup)

describe('OnboardForm on a phone', () => {
  it('opens as a sheet, with Send above Cancel, and sends like the dialog', () => {
    render(<OnboardForm workspace="/tmp/project" />)
    const sheet = screen.getByRole('dialog', { name: 'Tell the agent about you' })
    expect(sheet.hasAttribute('data-bottom-sheet')).toBe(true)
    const footer = screen.getByRole('button', { name: 'Send' }).parentElement!
    expect(footer.className).toContain('flex-col-reverse')
    expect(Array.from(footer.children).map((button) => button.textContent)).toEqual(['Cancel', 'Send'])

    fireEvent.change(screen.getByLabelText('What should I call you?'), { target: { value: 'Alex' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(sendMessage.mock.calls[0][0]).toBe('/onboard\n- Call me: Alex\n- Reply in: English')
    expect(useOnboardStore.getState().open).toBe(false)
  })
})
