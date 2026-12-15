import { afterEach, describe, expect, it, mock } from 'bun:test'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const hapticCalls: string[] = []

mock.module('@/lib/haptics', () => ({
  softHapticFeedback: () => hapticCalls.push('soft'),
  mediumHapticFeedback: () => hapticCalls.push('medium'),
}))

import { LongPressButton } from '@/components/ui/long-press-button'

afterEach(() => {
  hapticCalls.length = 0
})

function pressOpts(extra?: Record<string, unknown>) {
  return { pointerType: 'touch', clientX: 50, clientY: 50, ...extra }
}

describe('LongPressButton', () => {
  it('marks the button as pressing while a touch press is armed', () => {
    render(
      <LongPressButton enabled onLongPress={() => {}}>
        Session
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    fireEvent.pointerDown(button, pressOpts())
    expect(button.dataset.pressing).toBe('true')

    fireEvent.pointerUp(button, pressOpts())
    expect(button.dataset.pressing).toBeUndefined()
  })

  it('does not arm for mouse pointers', () => {
    render(
      <LongPressButton enabled onLongPress={() => {}}>
        Session
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    fireEvent.pointerDown(button, pressOpts({ pointerType: 'mouse' }))
    expect(button.dataset.pressing).toBeUndefined()
  })

  it('does not arm when disabled', () => {
    render(
      <LongPressButton enabled={false} onLongPress={() => {}}>
        Session
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    fireEvent.pointerDown(button, pressOpts())
    expect(button.dataset.pressing).toBeUndefined()
  })

  it('cancels the press when the pointer moves beyond tolerance', () => {
    const onLongPress = mock(() => {})
    render(
      <LongPressButton enabled onLongPress={onLongPress}>
        Session
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    fireEvent.pointerDown(button, pressOpts())
    fireEvent.pointerMove(button, pressOpts({ clientY: 80 }))
    expect(button.dataset.pressing).toBeUndefined()
    expect(onLongPress).not.toHaveBeenCalled()
  })

  it('fires onLongPress with a medium haptic after the hold threshold', async () => {
    const onLongPress = mock(() => {})
    render(
      <LongPressButton enabled onLongPress={onLongPress}>
        Session
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    fireEvent.pointerDown(button, pressOpts())
    await waitFor(() => expect(onLongPress).toHaveBeenCalledTimes(1), {
      timeout: 1500,
    })

    expect(hapticCalls).toEqual(['medium'])
    expect(button.dataset.pressing).toBeUndefined()
  })

  it('swallows the release click after a hold even when the sheet it opened took the pointer', async () => {
    // The opened sheet's scrim rises under the finger: the row gets a
    // pointerleave, then the release's click lands on the scrim, which closes.
    const onScrimClick = mock(() => {})
    render(
      <>
        <LongPressButton enabled onLongPress={() => {}}>
          Commit
        </LongPressButton>
        <div data-testid="scrim" onClick={onScrimClick} />
      </>,
    )
    const button = screen.getByRole('button')
    const scrim = screen.getByTestId('scrim')

    fireEvent.pointerDown(button, pressOpts())
    await waitFor(() => expect(hapticCalls).toEqual(['medium']), { timeout: 1500 })
    fireEvent.pointerLeave(button, pressOpts())
    fireEvent.pointerUp(scrim, pressOpts())
    fireEvent.click(scrim)

    expect(onScrimClick).not.toHaveBeenCalled()
  })

  it('lets the next tap through after a hold', async () => {
    const onClick = mock(() => {})
    render(
      <LongPressButton enabled onLongPress={() => {}} onClick={onClick}>
        Commit
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    fireEvent.pointerDown(button, pressOpts())
    await waitFor(() => expect(hapticCalls).toEqual(['medium']), { timeout: 1500 })
    fireEvent.pointerUp(button, pressOpts())
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()

    fireEvent.pointerDown(button, pressOpts())
    fireEvent.pointerUp(button, pressOpts())
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('keeps the scale-press affordance classes on the button', () => {
    render(
      <LongPressButton enabled onLongPress={() => {}} className="custom">
        Session
      </LongPressButton>,
    )
    const button = screen.getByRole('button')

    expect(button.className).toContain('data-pressing:scale-[0.97]')
    expect(button.className).toContain('custom')
  })

  it('suppresses the iOS touch callout only while long-press is enabled', () => {
    const { rerender } = render(
      <LongPressButton enabled onLongPress={() => {}}>
        Session
      </LongPressButton>,
    )
    expect(screen.getByRole('button').className).toContain('[-webkit-touch-callout:none]')

    rerender(
      <LongPressButton enabled={false} onLongPress={() => {}}>
        Session
      </LongPressButton>,
    )
    expect(screen.getByRole('button').className).not.toContain('[-webkit-touch-callout:none]')
  })
})
