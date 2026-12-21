import { afterEach, describe, expect, it } from 'bun:test'
import { renderHook } from '@testing-library/react'
import { useKeepKeyboard } from '@/components/InputComposer/keepKeyboard'

function setup() {
  const textarea = document.createElement('textarea')
  document.body.appendChild(textarea)
  const ref = { current: textarea }
  const { result } = renderHook(() => useKeepKeyboard(ref, true))
  return { textarea, ...result.current }
}

function press(handlers: ReturnType<typeof setup>['keepKeyboard']) {
  let prevented = false
  handlers.onPointerDown?.({ preventDefault: () => { prevented = true } } as unknown as React.PointerEvent)
  return prevented
}

afterEach(() => {
  document.documentElement.removeAttribute('data-keyboard-open')
  document.body.innerHTML = ''
})

describe('useKeepKeyboard', () => {
  it('keeps focus in the box while the keyboard is up', () => {
    const { textarea, keepKeyboard, refocusAfterTap } = setup()
    textarea.focus()
    document.documentElement.setAttribute('data-keyboard-open', '')
    expect(press(keepKeyboard)).toBe(true)
    textarea.blur()
    refocusAfterTap()
    expect(document.activeElement).toBe(textarea)
  })

  it('does not raise the keyboard again after Back put it away with focus left in the box', () => {
    const { textarea, keepKeyboard, refocusAfterTap } = setup()
    textarea.focus()
    expect(press(keepKeyboard)).toBe(false)
    textarea.blur()
    refocusAfterTap()
    expect(document.activeElement).not.toBe(textarea)
  })
})
