/**
 * A long paste becomes a chip above the box, is sent as a tagged block after
 * the typed text, and comes back as a chip when the message is put back.
 */
import { describe, it, expect, afterEach, mock } from 'bun:test'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { createRef } from 'react'
import { InputComposer, type InputComposerHandle } from '@/components/InputComposer'
import { composeWithPastedText } from '@/lib/composer/pasted-text'

mock.module('lucide-react', () => new Proxy({}, { get: () => () => null }))

afterEach(cleanup)

const log = Array.from({ length: 312 }, (_, i) => `2026-12-14T09:12:${String(i % 60).padStart(2, '0')}Z INFO line ${i + 1}`).join('\n')

function setup() {
  const ref = createRef<InputComposerHandle>()
  const sent: string[] = []
  render(<InputComposer ref={ref} onSubmit={(content) => { sent.push(content) }} />)
  const box = screen.getByLabelText('Message input') as HTMLTextAreaElement
  return { ref, sent, box }
}

function paste(box: HTMLTextAreaElement, text: string) {
  fireEvent.paste(box, { clipboardData: { items: [], getData: (type: string) => (type === 'text/plain' ? text : '') } })
}

describe('long paste chip', () => {
  it('turns a 312-line paste into a chip, leaves the box empty, and sends it after the typed text', async () => {
    const { sent, box } = setup()
    paste(box, log)
    expect(box.value).toBe('')
    expect(await screen.findByRole('button', { name: 'Pasted text · 312 lines. Open' })).toBeTruthy()

    fireEvent.change(box, { target: { value: 'why does this fail?' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(sent).toEqual([composeWithPastedText('why does this fail?', [{ text: log }])])
    expect(screen.queryByRole('button', { name: /Pasted text/ })).toBeNull()
  })

  it('leaves a short paste to the box', () => {
    const { box } = setup()
    paste(box, 'just a few\nlines')
    expect(screen.queryByRole('button', { name: /Pasted text/ })).toBeNull()
  })

  it('keeps a paste inside an open code block as text', () => {
    const { box } = setup()
    fireEvent.change(box, { target: { value: '```\n' } })
    box.setSelectionRange(4, 4)
    paste(box, log)
    expect(screen.queryByRole('button', { name: /Pasted text/ })).toBeNull()
  })

  it('puts the text back in the box on undo right after the paste', () => {
    const { box } = setup()
    paste(box, log)
    fireEvent.keyDown(box, { key: 'z', metaKey: true })
    expect(box.value).toBe(log)
    expect(screen.queryByRole('button', { name: /Pasted text/ })).toBeNull()
  })

  it('sends a paste alone, with nothing typed', () => {
    const { sent, box } = setup()
    paste(box, log)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(sent).toEqual([composeWithPastedText('', [{ text: log }])])
  })

  it('brings the chip back when a sent message is set into the box (Edit, restore, history)', async () => {
    const { ref, box } = setup()
    act(() => ref.current?.setValue(composeWithPastedText('again', [{ text: log }])))
    expect(box.value).toBe('again')
    expect(await screen.findByRole('button', { name: 'Pasted text · 312 lines. Open' })).toBeTruthy()
  })

  it('removes the chip with its x', async () => {
    const { box } = setup()
    paste(box, log)
    fireEvent.click(await screen.findByRole('button', { name: 'Remove pasted text' }))
    expect(screen.queryByRole('button', { name: /Pasted text/ })).toBeNull()
  })
})
