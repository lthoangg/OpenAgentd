import { afterEach, describe, expect, it, mock } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { RemoveBadge } from '@/components/ui/remove-badge'

afterEach(cleanup)

describe('RemoveBadge', () => {
  it('removes without reaching the card it sits on', () => {
    const onRemove = mock(() => {})
    const onCard = mock(() => {})
    render(<div onClick={onCard}><RemoveBadge label="Remove file" onRemove={onRemove} /></div>)
    fireEvent.click(screen.getByRole('button', { name: 'Remove file' }))
    expect(onRemove).toHaveBeenCalledTimes(1)
    expect(onCard).not.toHaveBeenCalled()
  })

  it('keeps its drawn size and widens only its touch area, so it never covers the thumbnail', () => {
    render(<RemoveBadge label="Remove file" onRemove={() => {}} />)
    const badge = screen.getByRole('button', { name: 'Remove file' })
    expect(badge.className).toContain('touch-hit')
    expect(badge.getAttribute('data-slot')).not.toBe('button')
  })
})
