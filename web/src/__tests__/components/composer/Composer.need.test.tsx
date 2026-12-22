/** A need (question, plan, stopped run) takes the composer's place; the draft waits, hidden. */
import { afterEach, describe, expect, it, jest, mock } from 'bun:test'
import { mockPlatform } from '@/__tests__/helpers/comp-am/platform'
import { agentStream } from '@/__tests__/helpers/agent-stream'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useAgentStore } from '@/stores/useAgentStore'
import { useSettingsStore } from '@/stores/useSettingsStore'

mockPlatform(() => ({ isTauri: false, os: 'macos', isMacOverlay: false }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false, MOBILE_QUERY: '(max-width: 767px)' }))

const { Composer } = await import('@/components/composer/Composer')
const { ComposerError } = await import('@/components/ErrorNotice')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')

/** A stopped run whose error the store carries, as the server sends it. */
function stopRunOn(message: string, code: string) {
  useAgentStore.setState({ leadName: 'code', agentStreams: { code: agentStream({ status: 'working' }) } })
  useAgentStore.getState()._handleSSEEvent('error', { title: 'Provider Authentication Failed', message, code, category: 'provider' })
  useSettingsStore.setState({ open: false, section: 'appearance', selectedName: null })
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

  // Step 6.6: the need and the box crossfade into each other's place at fast
  // (index.css → [data-stage-swap]): the one coming fades in, in the flow,
  // while the one going stays over it, fading out, then leaves. The box does
  // not fade on first show.
  it('crossfades the need and the box, both ways, but not the box at first', async () => {
    const { rerender, container } = render(<Composer onSubmit={() => {}} need={null} />)
    const box = () => screen.getByLabelText('Message input').closest('[data-composer-box]')!
    expect(box().hasAttribute('data-stage-swap')).toBe(false)

    rerender(<Composer onSubmit={() => {}} need={<div>Which toggle style?</div>} />)
    expect(screen.getByText('Which toggle style?').closest('[data-stage-swap]')?.getAttribute('data-stage-swap')).toBe('in')
    // The box fades out over it, out of the flow and out of reach…
    expect(box().getAttribute('data-stage-swap')).toBe('out')
    expect(box().hasAttribute('hidden')).toBe(false)
    expect((box() as HTMLElement).inert).toBe(true)
    // …then hides, still mounted (its draft survives).
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(box().hasAttribute('hidden')).toBe(true)
    expect(box().hasAttribute('data-stage-swap')).toBe(false)

    rerender(<Composer onSubmit={() => {}} need={null} />)
    expect(box().getAttribute('data-stage-swap')).toBe('in')
    // The need stays a moment, fading out over the box, with its words.
    const leaving = screen.getByText('Which toggle style?').closest('[data-stage-swap]')!
    expect(leaving.getAttribute('data-stage-swap')).toBe('out')
    expect((leaving as HTMLElement).inert).toBe(true)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)) })
    expect(screen.queryByText('Which toggle style?')).toBeNull()
    expect(container.querySelectorAll('[data-stage-swap="out"]')).toHaveLength(0)
  })

  it('retries a stopped run with ⌘↵, and Reply in chat gives the box back', () => {
    const onRetry = mock(() => {})
    const onReply = mock(() => {})
    render(<ComposerError message="Rate limit reached." detail="429 · anthropic" copyText={null} onRetry={onRetry} onSwitchModel={() => {}} onReply={onReply} />)
    expect(screen.getByText('The run stopped')).toBeTruthy()
    expect(screen.getByText('429 · anthropic')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('bg-(--color-accent)')
    // Another provider's card is unchanged: its details stay on the transcript's error card.
    expect(screen.queryByRole('button', { name: 'Copy details' })).toBeNull()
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
          message="The free model's allowance is used up. Pick another model to keep working now."
          detail={null}
          copyText="usage_limit_reached"
          switchFirst
          resetsAt={resetsAt}
          onRetry={onRetry}
          onSwitchModel={onSwitchModel}
          onReply={() => {}}
        />,
      )
      const primary = (name: string) => screen.getByRole('button', { name }).className.includes('bg-(--color-accent)')
      expect(screen.getByText(/Resets in 3m/)).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Copy details' })).toBeTruthy()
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
    const { unmount } = render(<ComposerError message="It answered with an error 5 times in a row (HTTP 500). Your messages and the files changed so far are kept." detail={null} copyText={null} onReply={() => {}} />)
    expect(screen.queryByText('Your work so far is kept')).toBeNull()
    unmount()
    render(<ComposerError message="Rate limit reached." detail={null} copyText={null} onReply={() => {}} />)
    expect(screen.getByText('Your work so far is kept')).toBeTruthy()
  })

  // An authentication failure cannot be retried into working with the same
  // key: Fix key leads, opens Settings → Model providers at the provider
  // the error names, and Retry stays the secondary way on.
  it('leads an authentication failure with Fix key, opening the provider\'s settings', () => {
    stopRunOn('openrouter:anthropic/claude-sonnet rejected the request — authentication failed (HTTP 401): invalid key.', 'provider_auth_failed')
    const onRetry = mock(() => {})
    render(<ComposerError message="openrouter:anthropic/claude-sonnet rejected the request — authentication failed (HTTP 401): invalid key." detail={null} copyText={null} onRetry={onRetry} onSwitchModel={() => {}} onReply={() => {}} />)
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
    stopRunOn('The model rejected the request — authentication failed (HTTP 401).', 'provider_auth_failed')
    render(<ComposerError message="The model rejected the request — authentication failed (HTTP 401)." detail={null} copyText={null} onRetry={() => {}} onReply={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Fix key' }))
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'models', selectedName: null })
  })

  it('keeps Retry leading for a failure that is not an authentication one', () => {
    stopRunOn('It answered with an error 5 times in a row (HTTP 503).', 'provider_unavailable')
    render(<ComposerError message="It answered with an error 5 times in a row (HTTP 503)." detail={null} copyText={null} onRetry={() => {}} onReply={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Fix key' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('bg-(--color-accent)')
  })

  // After a reload the stored error is its text alone, with no code beside
  // it: the auth failure's own sentence still says what it was.
  it('leads the reloaded authentication failure with Fix key too', () => {
    useAgentStore.setState({
      leadName: 'code',
      agentStreams: {
        code: agentStream({ status: 'error', lastError: 'openrouter:anthropic/claude rejected the request — authentication failed (HTTP 401): invalid key.' }),
      },
    })
    useSettingsStore.setState({ open: false, section: 'appearance', selectedName: null })
    render(<ComposerError message="openrouter:anthropic/claude rejected the request — authentication failed (HTTP 401): invalid key." detail={null} copyText={null} onRetry={() => {}} onReply={() => {}} />)
    expect(screen.getByRole('button', { name: 'Fix key' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Fix key' }))
    expect(useSettingsStore.getState()).toMatchObject({ open: true, section: 'models-edit', selectedName: 'openrouter' })
  })
})
