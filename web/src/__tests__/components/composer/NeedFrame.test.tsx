/**
 * The composer-as-need frame's keys: ⌘↵ says the plain yes, ⌘⇧↵ the
 * stronger one. A held key fires auto-repeat keydowns; those repeats are
 * not presses, so one hold must say yes once, not twenty-one times.
 */
import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

import { getPlatform } from '@/hooks/use-platform'
import { NeedFrame } from '@/components/composer/NeedFrame'
import { _resetKeyboardForTests } from '@/lib/keyboard/dispatcher'

const MOD = getPlatform().os === 'macos' ? { metaKey: true } : { ctrlKey: true }

function sendEnter(init: KeyboardEventInit = {}): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...MOD, ...init }),
  )
}

afterEach(() => {
  cleanup()
  _resetKeyboardForTests()
})

describe('NeedFrame keys', () => {
  it('says yes once per real press, not once per repeat of a held key', () => {
    const onYes = mock(() => {})
    render(<NeedFrame tone="plan" caption="Plan" onYes={onYes} />)
    sendEnter()
    for (let i = 0; i < 20; i++) sendEnter({ repeat: true })
    expect(onYes).toHaveBeenCalledTimes(1)
  })

  it('keeps going once per real ⌘⇧↵ press, not once per repeat', () => {
    const onKeepGoing = mock(() => {})
    render(<NeedFrame tone="plan" caption="Plan" onKeepGoing={onKeepGoing} />)
    sendEnter({ shiftKey: true })
    for (let i = 0; i < 20; i++) sendEnter({ shiftKey: true, repeat: true })
    expect(onKeepGoing).toHaveBeenCalledTimes(1)
  })
})
