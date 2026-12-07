/** A need (question, plan, stopped run) takes the composer's place; the draft waits, hidden. */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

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
  it('shows the need in the box\'s place and keeps the box mounted, hidden', () => {
    const { rerender } = render(<Composer onSubmit={() => {}} need={<div>Which toggle style?</div>} />)
    expect(screen.getByText('Which toggle style?')).toBeTruthy()
    const box = screen.getByLabelText('Message input')
    expect(box.closest('[hidden]')).not.toBeNull()

    rerender(<Composer onSubmit={() => {}} need={null} />)
    expect(screen.queryByText('Which toggle style?')).toBeNull()
    expect(screen.getByLabelText('Message input').closest('[hidden]')).toBeNull()
    // The same box, not a new one: what it holds (a draft, plan comments) stays.
    expect(screen.getByLabelText('Message input')).toBe(box)
    rerender(<Composer onSubmit={() => {}} need={<div>Again?</div>} />)
    expect(screen.getByLabelText('Message input')).toBe(box)
  })

  // Step 6.6: the need and the box crossfade into each other's place at fast
  // (index.css → [data-stage-swap]); the box does not fade on first show.
  it('fades the need in, and the box when it comes back, but not the box at first', () => {
    const { rerender, container } = render(<Composer onSubmit={() => {}} need={null} />)
    const boxWrapper = () => screen.getByLabelText('Message input').closest('[data-composer-box]')!
    expect(boxWrapper().hasAttribute('data-stage-swap')).toBe(false)

    rerender(<Composer onSubmit={() => {}} need={<div>Which toggle style?</div>} />)
    expect(screen.getByText('Which toggle style?').closest('[data-stage-swap]')).not.toBeNull()

    rerender(<Composer onSubmit={() => {}} need={null} />)
    expect(boxWrapper().hasAttribute('data-stage-swap')).toBe(true)
    expect(container.querySelectorAll('[data-stage-swap]')).toHaveLength(1)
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
})
