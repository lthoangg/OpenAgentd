/** The line under the message box when a message did not go out. */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { SendFailure } from '@/components/AgentChatView/SendFailure'
import { NO_FAILURES } from '@/stores/useAgentStore/failure-state'
import { useAgentStore } from '@/stores/useAgentStore'

const fail = (message: string) => useAgentStore.setState({
  failureSlots: { ...NO_FAILURES, send: { kind: 'failed', error: { title: "Couldn't send the message", message } } },
})

afterEach(() => {
  cleanup()
  useAgentStore.setState({ failureSlots: NO_FAILURES })
})

describe('SendFailure', () => {
  it('draws nothing while nothing failed', () => {
    render(<SendFailure />)
    expect(document.querySelector('[data-send-failure]')).toBeNull()
  })

  it("says it can't reach the server, in words", () => {
    fail('Failed to fetch')
    render(<SendFailure />)
    expect(screen.getByRole('alert').textContent).toBe("Not sent. Can't reach the server.")
    expect(screen.queryByRole('button')).toBeNull()
  })

  it("keeps a sentence the server wrote, and puts anything else under Details", () => {
    fail('This folder is no longer a workspace.')
    const { unmount } = render(<SendFailure />)
    expect(screen.getByRole('alert').textContent).toBe('Not sent. This folder is no longer a workspace.')
    unmount()

    fail('sendMessage failed: 500')
    render(<SendFailure />)
    expect(screen.getByRole('alert').textContent).toBe('Not sent. Try again.')
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from the send' }))
    expect(screen.getByText('sendMessage failed: 500')).toBeTruthy()
  })
})
