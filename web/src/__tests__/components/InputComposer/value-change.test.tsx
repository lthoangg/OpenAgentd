/**
 * The composer tells its owner when the text changes, so the owner can save
 * the draft. It stays quiet about the empty box it mounts with and about a
 * new listener (another session's) seeing the same text: either would write
 * over the draft of the session being opened.
 */
import { describe, it, expect, afterEach, mock } from 'bun:test'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { createRef } from 'react'
import { InputComposer, type InputComposerHandle } from '@/components/InputComposer'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

afterEach(cleanup)

describe('InputComposer onValueChange', () => {
  it('reports typed and restored text, not the empty box it mounts with', () => {
    const ref = createRef<InputComposerHandle>()
    const seen: string[] = []
    render(<InputComposer ref={ref} onSubmit={() => {}} onValueChange={(v) => seen.push(v)} />)
    expect(seen).toEqual([])

    fireEvent.change(screen.getByLabelText('Message input'), { target: { value: 'half a thought' } })
    act(() => ref.current?.setValue(''))
    expect(seen).toEqual(['half a thought', ''])
  })

  it('says nothing to a new listener while the text is unchanged', () => {
    const first = mock((_v: unknown) => {})
    const second = mock((_v: unknown) => {})
    const { rerender } = render(<InputComposer onSubmit={() => {}} onValueChange={first} />)
    fireEvent.change(screen.getByLabelText('Message input'), { target: { value: 'for alpha' } })

    rerender(<InputComposer onSubmit={() => {}} onValueChange={second} />)
    expect(second).not.toHaveBeenCalled()
  })

  // The first message of a new chat moves the chat's draft to the session it
  // creates; when the empty box was reported only after that, the sent text
  // was saved as the session's draft and came back on reload.
  it('reports the cleared box before it hands the message over', () => {
    const seen: string[] = []
    const onSubmit = mock(() => { seen.push('submit') })
    render(<InputComposer onSubmit={onSubmit} onValueChange={(v) => seen.push(v)} />)
    const input = screen.getByLabelText('Message input')
    fireEvent.change(input, { target: { value: 'ship it' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(['ship it', '', 'submit'])
  })
})
