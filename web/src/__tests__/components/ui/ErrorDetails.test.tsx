/** An error line's raw text (a service's JSON, a stack's message) waits behind Details. */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ErrorDetails } from '@/components/ui/error-details'

afterEach(cleanup)

describe('ErrorDetails', () => {
  it('folds the raw error away until Details opens it', () => {
    render(<ErrorDetails of="linear" error='{"error":"invalid_grant"}' />)
    expect(screen.queryByText(/invalid_grant/)).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Details of the error from linear' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByText(/invalid_grant/)).toBeTruthy()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('shows nothing when there is no raw text to show', () => {
    const { container } = render(<ErrorDetails of="x" error="  " />)
    expect(container.textContent).toBe('')
  })
})
