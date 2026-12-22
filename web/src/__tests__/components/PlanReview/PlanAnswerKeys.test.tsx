/**
 * The plan tab's answer keys: ⌘↵ approves and ⌘⇧↵ approves and keeps
 * going, only while the tab is on screen and only from inside it (or from
 * nowhere in particular). A held key repeats keydowns: one hold answers
 * once, and a repeat pressed in a field the keys decline claims the repeat
 * instead of passing it on (the dispatcher's rule for repeat-owning keys).
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { act, cleanup, render, screen } from '@testing-library/react'
import { useRef } from 'react'

import { getPlatform } from '@/hooks/use-platform'
import { PlanAnswerKeys } from '@/components/PlanReview/PlanAnswerKeys'
import { resetPlanSurface, usePlanSurface } from '@/components/PlanReview/plan-surface'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'

const MOD = getPlatform().os === 'macos' ? { metaKey: true } : { ctrlKey: true }

const approve = mock(() => {})
const approveAs = mock(() => {})
const decision = {
  approve,
  approveAs,
  canKeepGoing: true,
  submitting: false,
  onlyKeepGoing: false,
  keepGoingTurnsProblem: null,
} as never

function Host() {
  const within = useRef<HTMLDivElement | null>(null)
  return (
    <>
      <div ref={within} data-testid="tab">
        <button data-testid="inside">inside the tab</button>
      </div>
      <input data-testid="outside" />
      <PlanAnswerKeys decision={decision} blocked={false} within={within} />
    </>
  )
}

function press(target: EventTarget, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
  resetPlanSurface()
  approve.mockClear()
  approveAs.mockClear()
})

describe('PlanAnswerKeys', () => {
  it('answers once per real press, not once per repeat of a held key', () => {
    act(() => usePlanSurface.setState({ tabShown: true }))
    render(<Host />)
    const inside = screen.getByTestId('inside')
    press(inside, { key: 'Enter', ...MOD })
    for (let i = 0; i < 20; i++) press(inside, { key: 'Enter', ...MOD, repeat: true })
    expect(approve).toHaveBeenCalledTimes(1)
    expect(approveAs).not.toHaveBeenCalled()
  })

  it('keeps ⌘⇧↵ to one press per hold', () => {
    act(() => usePlanSurface.setState({ tabShown: true }))
    render(<Host />)
    const inside = screen.getByTestId('inside')
    press(inside, { key: 'Enter', ...MOD, shiftKey: true })
    for (let i = 0; i < 20; i++) press(inside, { key: 'Enter', ...MOD, shiftKey: true, repeat: true })
    expect(approveAs).toHaveBeenCalledTimes(1)
    expect(approve).not.toHaveBeenCalled()
  })

  it('leaves a fresh press in a field outside the tab to it, and claims the repeats', () => {
    act(() => usePlanSurface.setState({ tabShown: true }))
    render(<Host />)
    const outside = screen.getByTestId('outside')
    outside.focus()
    // The handler declines a fresh press from outside the tab: the key is
    // left to whatever owns it elsewhere.
    expect(press(outside, { key: 'Enter', ...MOD }).defaultPrevented).toBe(false)
    expect(approve).not.toHaveBeenCalled()
    // The repeats of that hold stop at the owner of the chord instead of
    // falling on another handler: one hold, one press, nowhere.
    expect(press(outside, { key: 'Enter', ...MOD, repeat: true }).defaultPrevented).toBe(true)
    expect(approve).not.toHaveBeenCalled()
  })
})
