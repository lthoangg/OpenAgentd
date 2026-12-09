/**
 * A modal opened by a tap or a click takes focus without the keyboard ring,
 * and hands it back to its trigger the same way; one opened from the
 * keyboard keeps the ring both ways (B1: a ring along the "+" sheet's top
 * edge, and on the run chip after its sheet closed).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

import { useModalFocus } from '@/hooks/useModalFocus'

afterEach(cleanup)

function Sheet({ onClose }: { onClose: () => void }) {
  useModalFocus(true, onClose)
  return (
    <div role="dialog" aria-label="Sheet" tabIndex={-1} data-modal-focus="true">
      <button type="button" onClick={onClose}>Done</button>
    </div>
  )
}

function Harness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Model</button>
      {open && <Sheet onClose={() => setOpen(false)} />}
    </>
  )
}

const quiet = (el: Element) => el.hasAttribute('data-quiet-focus')

describe('useModalFocus and the focus ring', () => {
  it('a tap opens it quietly and returns focus quietly', async () => {
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'Model' })
    trigger.focus()
    fireEvent.pointerDown(trigger, { pointerType: 'touch' })
    fireEvent.click(trigger)
    const done = await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Done' })
      expect(document.activeElement).toBe(button)
      return button
    })
    expect(quiet(done)).toBe(true)

    fireEvent.pointerDown(done, { pointerType: 'touch' })
    await act(async () => { fireEvent.click(done) })
    expect(document.activeElement).toBe(trigger)
    expect(quiet(trigger)).toBe(true)
  })

  it('the keyboard opens it with the ring and returns focus with it', async () => {
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'Model' })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'Enter' })
    fireEvent.click(trigger)
    const done = await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Done' })
      expect(document.activeElement).toBe(button)
      return button
    })
    expect(quiet(done)).toBe(false)

    fireEvent.keyDown(done, { key: 'Enter' })
    await act(async () => { fireEvent.click(done) })
    expect(document.activeElement).toBe(trigger)
    expect(quiet(trigger)).toBe(false)
  })
})
