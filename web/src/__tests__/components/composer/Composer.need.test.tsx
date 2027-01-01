/** A need (question, plan, stopped run) takes the composer's place; the draft waits, hidden. */
import { afterEach, describe, expect, it, jest, mock } from 'bun:test'
import { mockPlatform } from '@/__tests__/helpers/comp-am/platform'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useSettingsStore } from '@/stores/useSettingsStore'

mockPlatform(() => ({ isTauri: false, os: 'macos', isMacOverlay: false }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false, MOBILE_QUERY: '(max-width: 767px)' }))

const { Composer } = await import('@/components/composer/Composer')
const { ComposerError } = await import('@/components/ErrorNotice')
const { plainError } = await import('@/components/AgentView/plain-error')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')

/** The stopped run's error, read as the store reads it (``runStoppedError``). */
function stopped(message: string, more: { code?: string; switchFirst?: boolean; resetsAt?: number } = {}) {
  const { code, switchFirst = false, resetsAt = null } = more
  return { ...plainError(message, code ? { code } : undefined), id: 'e1', switchFirst, resetsAt }
}

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
})

describe('Composer with a need', () => {
  it('shows the need in the box\'s place and keeps the box mounted, hidden', async () => {
    const { rerender } = render(<Composer onSubmit={() => {}} need={<div>Which toggle style?</div>} />)
    expect(screen.getByText('Which toggle style?')).toBeTruthy()
    const box = screen.getByLabelText('Message input')
    expect(box.closest('[hidden]')).not.toBeNull()

    rerender(<Composer onSubmit={() => {}} need={null} />)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(screen.queryByText('Which toggle style?')).toBeNull()
    expect(screen.getByLabelText('Message input').closest('[hidden]')).toBeNull()
    // The same box, not a new one: what it holds (a draft, plan comments) stays.
    expect(screen.getByLabelText('Message input')).toBe(box)
    rerender(<Composer onSubmit={() => {}} need={<div>Again?</div>} />)
    expect(screen.getByLabelText('Message input')).toBe(box)
  })

  // Their words never show through each other: the one going leaves at once.
  it('swaps the need and the box at once, fading in the one that comes, but not the box at first', () => {
    const { rerender } = render(<Composer onSubmit={() => {}} need={null} />)
    const box = () => screen.getByLabelText('Message input').closest('[data-composer-box]')!
    expect(box().hasAttribute('data-stage-swap')).toBe(false)

    rerender(<Composer onSubmit={() => {}} need={<div>Which toggle style?</div>} />)
    expect(screen.getByText('Which toggle style?').closest('[data-stage-swap]')).not.toBeNull()
    expect(box().hasAttribute('hidden')).toBe(true)

    rerender(<Composer onSubmit={() => {}} need={null} />)
    expect(screen.queryByText('Which toggle style?')).toBeNull()
    expect(box().hasAttribute('hidden')).toBe(false)
    expect(box().hasAttribute('data-stage-swap')).toBe(true)
  })

  it('retries a stopped run with ⌘↵, and Reply in chat gives the box back', () => {
    const onRetry = mock(() => {})
    const onReply = mock(() => {})
    render(<ComposerError error={stopped('openai:gpt rejected the request (HTTP 400): invalid_request_error: The prompt is too long.')} onRetry={onRetry} onSwitchModel={() => {}} onReply={onReply} />)
    expect(screen.getByRole('group', { name: 'The run stopped' })).toBeTruthy()
    expect(screen.getByText('The provider rejected this request')).toBeTruthy()
    expect(screen.getByText('The prompt is too long. Your work so far is kept.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('bg-(--color-accent)')
    // The service's own text waits under Details, to read and to copy.
    fireEvent.click(screen.getByRole('button', { name: 'Details of the error from this run' }))
    expect(screen.getByText(/rejected the request \(HTTP 400\): invalid_request_error/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy details' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat' }))
    expect(onReply).toHaveBeenCalledTimes(1)
  })

  it('leads with Switch model while the hosted model refuses, counts down to its reset, then leads with Retry', () => {
    jest.useFakeTimers()
    try {
      const onRetry = mock(() => {})
      const onSwitchModel = mock(() => {})
      const resetsAt = Math.ceil(Date.now() / 1000) + 150
      render(
        <ComposerError
          error={stopped("The free model's allowance is used up. Pick another model to keep working now.", { code: 'usage_limit_reached', switchFirst: true, resetsAt })}
          onRetry={onRetry}
          onSwitchModel={onSwitchModel}
          onReply={() => {}}
        />,
      )
      const primary = (name: string) => screen.getByRole('button', { name }).className.includes('bg-(--color-accent)')
      expect(screen.getByText(/Resets in 3m/)).toBeTruthy()
      expect([primary('Switch model'), primary('Retry')]).toEqual([true, false])
      fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
      expect([onSwitchModel.mock.calls.length, onRetry.mock.calls.length]).toEqual([1, 0])

      act(() => jest.advanceTimersByTime(60_000))
      expect(screen.getByText(/Resets in 2m/)).toBeTruthy()
      act(() => jest.advanceTimersByTime(91_000))
      expect(screen.getByText(/You can retry now/)).toBeTruthy()
      expect([primary('Switch model'), primary('Retry')]).toEqual([false, true])
    } finally {
      jest.useRealTimers()
    }
  })

  it('says the work is kept once, whether or not the message already says it', () => {
    render(<ComposerError error={stopped('Acme answered with an error 5 times in a row (HTTP 500). Your messages and the files changed so far are kept.')} onReply={() => {}} />)
    expect(screen.getByText('Acme answered with an error 5 times in a row')).toBeTruthy()
    expect(screen.getByText('Your work so far is kept.')).toBeTruthy()
    expect(screen.queryByText(/files changed so far/)).toBeNull()
  })

  // An authentication failure cannot be retried into working with the same
  // key: Fix key leads, opens Settings → Model providers at the provider
  // the error names, and Retry stays the secondary way on.
  it('leads an authentication failure with Fix key, opening the provider\'s settings', () => {
    const onRetry = mock(() => {})
    render(<ComposerError error={stopped('openrouter:anthropic/claude-sonnet rejected the request — authentication failed (HTTP 401): invalid key.')} onRetry={onRetry} onSwitchModel={() => {}} onReply={() => {}} />)
    const primary = (name: string) => screen.getByRole('button', { name }).className.includes('bg-(--color-accent)')
    expect(primary('Fix key')).toBe(true)
    expect(primary('Retry')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Fix key' }))
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'models-edit', selectedName: 'openrouter' })

    // ⌘↵ follows the primary button, not Retry.
    useSettingsStore.setState({ open: false, selectedName: null })
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(onRetry).not.toHaveBeenCalled()
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'models-edit', selectedName: 'openrouter' })
  })

  it('opens the provider list when an authentication failure names no provider', () => {
    render(<ComposerError error={stopped('The model rejected the request — authentication failed (HTTP 401).')} onRetry={() => {}} onReply={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Fix key' }))
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'models', selectedName: null })
  })

  it('keeps Retry leading for a failure that is not an authentication one', () => {
    render(<ComposerError error={stopped('It answered with an error 5 times in a row (HTTP 503).')} onRetry={() => {}} onReply={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Fix key' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('bg-(--color-accent)')
  })
})
