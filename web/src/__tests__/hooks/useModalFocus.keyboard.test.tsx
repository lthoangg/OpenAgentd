/**
 * On a touch screen, focus in a text field raises the soft keyboard. A modal
 * closing hands focus back to the composer (or any text field) only when the
 * keyboard was up as it opened: closing Side questions or "+", or Cancel on
 * "Discard changes?", raised a keyboard the user had put away (audit N9).
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

import { useModalFocus } from '@/hooks/useModalFocus'

const realMatchMedia = window.matchMedia

function touchFirst() {
  window.matchMedia = ((query: string) => ({
    matches: query === '(pointer: coarse)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia
}

afterEach(() => {
  cleanup()
  window.matchMedia = realMatchMedia
  document.documentElement.removeAttribute('data-keyboard-open')
})

function Sheet() {
  useModalFocus(true)
  return (
    <div role="dialog" aria-label="Sheet" tabIndex={-1} data-modal-focus="true">
      <button type="button">Done</button>
    </div>
  )
}

let setOpen: (open: boolean) => void = () => {}

function Harness() {
  const [open, set] = useState(false)
  setOpen = set
  return (
    <>
      <textarea aria-label="Message input" />
      {open && <Sheet />}
    </>
  )
}

async function openAndClose() {
  await act(async () => setOpen(true))
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Done' })))
  await act(async () => setOpen(false))
}

describe('useModalFocus and the soft keyboard', () => {
  it('leaves the composer unfocused when the keyboard was down as the sheet opened', async () => {
    touchFirst()
    render(<Harness />)
    const composer = screen.getByLabelText('Message input')
    composer.focus()

    await openAndClose()

    expect(document.activeElement).not.toBe(composer)
  })

  it('gives focus back to the composer when the keyboard was up as the sheet opened', async () => {
    touchFirst()
    render(<Harness />)
    const composer = screen.getByLabelText('Message input')
    composer.focus()
    document.documentElement.setAttribute('data-keyboard-open', '')

    await openAndClose()

    expect(document.activeElement).toBe(composer)
  })

  it('always gives focus back to a text field with a mouse and a hardware keyboard', async () => {
    render(<Harness />)
    const composer = screen.getByLabelText('Message input')
    composer.focus()

    await openAndClose()

    expect(document.activeElement).toBe(composer)
  })
})
