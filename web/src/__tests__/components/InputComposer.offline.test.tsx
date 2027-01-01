/**
 * While the server does not answer, desktop's Send says so instead of
 * looking ready (desktop mockup 12.1): it is disabled with the reason, Enter
 * sends nothing, and the draft stays in the box for when it is back.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { mockPlatform } from '@/__tests__/helpers/comp-am/platform'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

mockPlatform(() => ({ isTauri: false, os: 'macos', isMacOverlay: false }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false }))

import { InputComposer } from '@/components/InputComposer'

afterEach(cleanup)

const REASON = "Can't reach the server. Your message stays here."

describe('InputComposer — offline', () => {
  it('keeps the draft and sends nothing while the server is unreachable', async () => {
    const onSubmit = mock((..._args: unknown[]) => {})
    const user = userEvent.setup()
    render(<InputComposer onSubmit={onSubmit} sendBlockedReason={REASON} />)
    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement
    await user.type(input, 'run the tests')
    await user.keyboard('{Enter}')

    expect(onSubmit).not.toHaveBeenCalled()
    expect(input.value).toBe('run the tests')
    const send = screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    expect(send.getAttribute('aria-description')).toBe(REASON)
  })

  it('sends once the server answers again', async () => {
    const onSubmit = mock((..._args: unknown[]) => {})
    const user = userEvent.setup()
    const { rerender } = render(<InputComposer onSubmit={onSubmit} sendBlockedReason={REASON} />)
    await user.type(screen.getByLabelText('Message input'), 'run the tests')
    rerender(<InputComposer onSubmit={onSubmit} sendBlockedReason={null} />)
    await user.keyboard('{Enter}')
    expect(onSubmit.mock.calls[0]?.[0]).toBe('run the tests')
  })

  it('shows why Send is blocked once there is something to send', async () => {
    render(<InputComposer onSubmit={mock((..._args: unknown[]) => {})} sendBlockedReason={REASON} />)
    expect(screen.queryByText(REASON)).toBeNull()
    await userEvent.setup().type(screen.getByLabelText('Message input'), 'hi')
    expect(screen.getByText(REASON)).toBeTruthy()
  })

  // The Send button is disabled while blocked, so it cannot take focus and
  // its description never reaches a screen reader: the box itself points at
  // the reason instead.
  it('points the message box at the reason while Send is blocked', async () => {
    render(<InputComposer onSubmit={mock((..._args: unknown[]) => {})} sendBlockedReason={REASON} />)
    await userEvent.setup().type(screen.getByLabelText('Message input'), 'hi')
    const describedBy = (screen.getByLabelText('Message input') as HTMLTextAreaElement).getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy as string)?.textContent).toBe(REASON)
  })

  // A blocked send never clears or sends the box, but a draft that starts
  // with "/" still reaches the parent: the slash command in it runs without
  // a send (the parent drops a plain message that is not one).
  it('lets a typed slash command through while Send is blocked', async () => {
    const onSubmit = mock((..._args: unknown[]) => {})
    const user = userEvent.setup()
    render(<InputComposer onSubmit={onSubmit} sendBlockedReason={REASON} />)
    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement
    await user.type(input, '/model')
    await user.keyboard('{Enter}')

    expect(onSubmit.mock.calls[0]?.[0]).toBe('/model')
    expect(input.value).toBe('/model')
  })

  // A command the parent handled leaves the box as a send that goes out
  // does; a plain message that only looks like one stays whole.
  it('clears the box when the blocked text was a command the parent handled', async () => {
    const onSubmit = mock(async () => true)
    const user = userEvent.setup()
    render(<InputComposer onSubmit={onSubmit} sendBlockedReason={REASON} />)
    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement
    await user.type(input, '/model')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(input.value).toBe(''))
  })

  it('keeps the draft whole when the blocked text was not handled', async () => {
    const onSubmit = mock(async () => false)
    const user = userEvent.setup()
    render(<InputComposer onSubmit={onSubmit} sendBlockedReason={REASON} />)
    const input = screen.getByLabelText('Message input') as HTMLTextAreaElement
    await user.type(input, '/fix the login bug')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(input.value).toBe('/fix the login bug')
  })
})
