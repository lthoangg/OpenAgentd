/**
 * The label of a chip clips its overflow (it truncates), and the chip sets
 * leading-none for its box: the label's own line box was then as tall as the
 * font size and cut the tail of a g, p or y. The label sets a line height of
 * its own.
 */
import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { Chip } from '@/components/ui/chip'

afterEach(cleanup)

describe('Chip label', () => {
  it('has a line height taller than the font, so a descender is not clipped', () => {
    render(<Chip>Running</Chip>)

    const label = screen.getByText('Running')
    expect(label.className).toContain('truncate')
    expect(label.className).toMatch(/\bleading-(4|tight|snug|normal)\b/)
  })
})
