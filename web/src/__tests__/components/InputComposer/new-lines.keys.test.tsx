/**
 * The composer's Enter next to lists and code blocks: ⇧↵ continues a list,
 * and Enter sends everywhere, an open code block included.
 */
import { describe, it, expect, afterEach, mock } from 'bun:test'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { InputComposer } from '@/components/InputComposer'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

afterEach(cleanup)

function setup(value: string) {
  const sent: string[] = []
  render(<InputComposer onSubmit={(content) => { sent.push(content) }} />)
  const box = screen.getByLabelText('Message input') as HTMLTextAreaElement
  fireEvent.change(box, { target: { value } })
  box.setSelectionRange(value.length, value.length)
  return { sent, box }
}

describe('Enter beside lists and code blocks', () => {
  it('⇧↵ on a numbered item starts the next number, and nothing is sent', () => {
    const { sent, box } = setup('Steps:\n1. bump\n2. verify')
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(box.value).toBe('Steps:\n1. bump\n2. verify\n3. ')
    expect(sent).toEqual([])
  })

  it('⇧↵ in the middle of a list leaves the caret in the new item for the very next key', () => {
    const { box } = setup('- one\n- two')
    box.setSelectionRange(5, 5)
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(box.value).toBe('- one\n- \n- two')
    expect([box.selectionStart, box.selectionEnd]).toEqual([8, 8])
  })

  it('Enter inside an open code block sends, like anywhere else', () => {
    const { sent, box } = setup('Why slow?\n```ts\nfor (const row of rows) {')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(sent).toEqual(['Why slow?\n```ts\nfor (const row of rows) {'])
  })

  it('⇧↵ inside an open code block adds a line and sends nothing', () => {
    const { sent, box } = setup('Why slow?\n```ts\nfor (const row of rows) {')
    const event = fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    expect(sent).toEqual([])
    // Not prevented: the browser adds the line.
    expect(event).toBe(true)
  })
})
