/** A need (question, plan, stopped run) takes the composer's place; the draft waits, hidden. */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

mock.module('@/hooks/use-platform', () => ({
  usePlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
  getPlatform: () => ({ isTauri: false, os: 'macos', isMacOverlay: false }),
}))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => false, MOBILE_QUERY: '(max-width: 767px)' }))

const { Composer } = await import('@/components/composer/Composer')
const { ComposerError } = await import('@/components/ErrorNotice')
const { _resetKeyboardForTests } = await import('@/lib/keyboard/dispatcher')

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
    render(<ComposerError message="Rate limit reached." detail="429 · anthropic" onRetry={onRetry} onSwitchModel={() => {}} onReply={onReply} />)
    expect(screen.getByText('The run stopped')).toBeTruthy()
    expect(screen.getByText('429 · anthropic')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true })
    expect(onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Reply in chat' }))
    expect(onReply).toHaveBeenCalledTimes(1)
  })

  it('says the work is kept once, whether or not the message already says it', () => {
    const { unmount } = render(<ComposerError message="It answered with an error 5 times in a row (HTTP 500). Your messages and the files changed so far are kept." detail={null} onReply={() => {}} />)
    expect(screen.queryByText('Your work so far is kept')).toBeNull()
    unmount()
    render(<ComposerError message="Rate limit reached." detail={null} onReply={() => {}} />)
    expect(screen.getByText('Your work so far is kept')).toBeTruthy()
  })
})
