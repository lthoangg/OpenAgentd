/**
 * The stop key wired through the keyboard dispatcher: esc esc stops the run.
 * A held key fires auto-repeat keydowns; those repeats are not presses, so
 * they must neither arm nor stop.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'

import { useStopKey } from '@/components/InputComposer/useStopKey'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'

function Probe({ canStop, onStop }: { canStop: boolean; onStop: () => void }) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  useStopKey({ canStop, onStop, rootRef })
  return <div ref={rootRef} data-testid="composer" />
}

function pressEsc(target: EventTarget, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }))
}

// Real key events are separate tasks; each press flushes React so the
// two-press window sees the state the previous press left.
function press(target: EventTarget, init: KeyboardEventInit = {}): void {
  act(() => pressEsc(target, init))
}

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
})

describe('useStopKey', () => {
  it('does not stop on auto-repeat of a held Escape', () => {
    const onStop = mock(() => {})
    const { getByTestId } = render(<Probe canStop onStop={onStop} />)
    const composer = getByTestId('composer')
    press(composer)
    for (let i = 0; i < 20; i++) press(composer, { repeat: true })
    expect(onStop).not.toHaveBeenCalled()
  })

  it('stops on two real Escape presses within the window', () => {
    const onStop = mock(() => {})
    const { getByTestId } = render(<Probe canStop onStop={onStop} />)
    const composer = getByTestId('composer')
    press(composer)
    press(composer)
    expect(onStop).toHaveBeenCalledTimes(1)
  })
})
