/**
 * On a phone Return never sends: on a list item it starts the next one, on an
 * empty item the list ends. Android sends that Return with no Enter keydown,
 * only as a line-break input, so both paths are covered.
 */
import { describe, it, expect, afterEach, mock } from 'bun:test'
import { act, render, screen, cleanup, fireEvent } from '@testing-library/react'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))
mock.module('@/hooks/use-mobile', () => ({ useIsMobile: () => true }))

import { InputComposer } from '@/components/InputComposer'

afterEach(cleanup)

function setup(value: string) {
  const sent: string[] = []
  render(<InputComposer onSubmit={(content) => { sent.push(content) }} />)
  const box = screen.getByLabelText('Message input') as HTMLTextAreaElement
  fireEvent.change(box, { target: { value } })
  box.setSelectionRange(value.length, value.length)
  return { sent, box }
}

function lineBreak(box: HTMLTextAreaElement): InputEvent {
  const event = new InputEvent('beforeinput', { inputType: 'insertLineBreak', bubbles: true, cancelable: true })
  act(() => { box.dispatchEvent(event) })
  return event
}

describe('Return beside lists on a phone', () => {
  it('Return on a bullet starts the next bullet, and nothing is sent', () => {
    const { sent, box } = setup('Todo:\n- milk')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).toBe('Todo:\n- milk\n- ')
    expect(sent).toEqual([])
  })

  it('Return on an empty item ends the list', () => {
    const { box } = setup('Todo:\n- milk\n- ')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(box.value).not.toMatch(/- $/)
  })

  it("an Android Return that arrives only as a line-break input continues a numbered list", () => {
    const { sent, box } = setup('1. bump')
    const event = lineBreak(box)
    expect(event.defaultPrevented).toBe(true)
    expect(box.value).toBe('1. bump\n2. ')
    expect(sent).toEqual([])
  })

  it('a line-break input on plain text is left to the browser', () => {
    const { box } = setup('hello')
    expect(lineBreak(box).defaultPrevented).toBe(false)
    expect(box.value).toBe('hello')
  })
})
