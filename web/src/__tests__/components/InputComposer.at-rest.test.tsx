/** A phone on its side keeps the empty box to one line (index.css reads the mark). */
import { afterEach, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { InputComposer } from '@/components/InputComposer'

afterEach(cleanup)

it('marks the box at rest only while there is nothing in it', () => {
  render(<InputComposer onSubmit={() => {}} />)
  const box = screen.getByLabelText('Message input')
  const pill = box.closest('[data-composer-pill]')
  expect(pill).toHaveAttribute('data-at-rest')
  fireEvent.change(box, { target: { value: 'hi' } })
  expect(pill).not.toHaveAttribute('data-at-rest')
  fireEvent.change(box, { target: { value: '' } })
  expect(pill).toHaveAttribute('data-at-rest')
})
