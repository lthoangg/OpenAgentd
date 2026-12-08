import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { Input } from '@/components/ui/input'

afterEach(cleanup)

const classes = (el: Element) => el.className.split(/\s+/)

describe('Input width', () => {
  it('fills its row by default', () => {
    render(<Input aria-label="Name" />)
    expect(classes(screen.getByLabelText('Name'))).toContain('w-full')
  })

  it('leaves the width to the caller when it is not full width, so a w-20 needs no !important (cn does not merge)', () => {
    render(<Input aria-label="Turns" fullWidth={false} className="w-20" />)
    const cls = classes(screen.getByLabelText('Turns'))
    expect(cls).toContain('w-20')
    expect(cls).not.toContain('w-full')
  })
})

describe('Input compact', () => {
  it('is a 24px field for a number inside a sentence, with no second padding or size to fight', () => {
    render(<Input aria-label="Turns" compact />)
    const cls = classes(screen.getByLabelText('Turns'))
    expect(cls).toEqual(expect.arrayContaining(['h-6', 'px-1.5', 'text-meta']))
    expect(cls).not.toContain('px-2.5')
    expect(cls).not.toContain('text-xs')
  })
})
