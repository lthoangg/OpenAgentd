/**
 * Build / Plan is one button: it names the mode in force and a tap switches
 * to the other, so the run deck spends one word on it, not two segments.
 */
import { afterEach, describe, expect, mock, test } from 'bun:test'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import { SessionModeToggle } from '@/components/SessionModeToggle'

afterEach(cleanup)

const classes = (el: Element) => el.className.toString().split(/\s+/)

describe('SessionModeToggle', () => {
  test('is one button naming the mode, and a tap switches to the other', () => {
    const onChange = mock((..._args: unknown[]) => {})
    const { rerender } = render(<SessionModeToggle mode="code" onChange={onChange} />)

    expect(screen.getAllByRole('button')).toHaveLength(1)
    const toggle = screen.getByRole('button', { name: 'Build. Switch to Plan' })
    fireEvent.click(toggle)
    expect(onChange).toHaveBeenLastCalledWith('plan')

    rerender(<SessionModeToggle mode="plan" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Plan. Switch to Build' }))
    expect(onChange).toHaveBeenLastCalledWith('code')
  })

  // Step 6.6: the amber is a colour change at instant, not a fade or a slide.
  test('changes to amber as a colour change at instant', () => {
    render(<SessionModeToggle mode="plan" onChange={() => {}} />)
    const chip = classes(screen.getByRole('button'))
    expect(chip).toContain('transition-colors')
    expect(chip).toContain('duration-(--motion-instant)')
  })

  test('tints Plan amber (the warn pair) and leaves Build on the keycap wash', () => {
    const { rerender } = render(<SessionModeToggle mode="code" onChange={() => {}} />)
    expect(classes(screen.getByRole('button'))).toContain('bg-(--bg-key)')

    rerender(<SessionModeToggle mode="plan" onChange={() => {}} />)
    expect(classes(screen.getByRole('button'))).toEqual(
      expect.arrayContaining(['bg-(--accent-orange-soft)', 'text-(--accent-orange-text)']),
    )
  })

  test('keeps its width across a switch: both words hold the slot, the other one unseen', () => {
    render(<SessionModeToggle mode="code" onChange={() => {}} />)
    const words = Array.from(screen.getByRole('button').querySelectorAll('[data-mode-word]'))
    expect(words.map((w) => [w.textContent, w.classList.contains('invisible'), w.getAttribute('aria-hidden')])).toEqual([
      ['Build', false, 'true'],
      ['Plan', true, 'true'],
    ])
  })

  test('marks a queued switch as not yet in force', () => {
    // The backend defers a mid-turn switch instead of stopping the turn, so
    // the toggle has to show the pick without claiming it is already active.
    render(<SessionModeToggle mode="plan" pending onChange={() => {}} />)

    const queued = screen.getByRole('button', { name: 'Plan (applies after the current turn). Switch to Build' })
    expect(queued.getAttribute('title')).toBe('Applies when the current turn finishes')
    // A dot in the corner, as on the deck's "+": italics are the preview tab's mark.
    expect(queued.querySelector('[data-pending-dot]')).not.toBeNull()
    expect(classes(queued)).not.toContain('italic')
  })

  test('does not annotate the mode when nothing is queued', () => {
    render(<SessionModeToggle mode="plan" onChange={() => {}} />)

    const active = screen.getByRole('button', { name: 'Plan. Switch to Build' })
    expect(active.getAttribute('title')).toBeNull()
    expect(active.querySelector('[data-pending-dot]')).toBeNull()
  })

  test('ignores a tap while disabled, but stays pressable so a press never steals focus', () => {
    const onChange = mock(() => {})
    render(<SessionModeToggle mode="code" disabled onChange={onChange} />)

    const toggle = screen.getByRole('button', { name: 'Build. Switch to Plan' }) as HTMLButtonElement
    expect(toggle.disabled).toBe(false)
    expect(toggle.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(toggle)
    expect(onChange).not.toHaveBeenCalled()
  })
})
