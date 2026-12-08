import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

import { KBD_CLASS, Kbd } from '@/components/ui/kbd'

afterEach(cleanup)

const classes = (el: Element | null) => (el?.className ?? '').split(/\s+/)

describe('Kbd', () => {
  it('is a keycap on the wash by default', () => {
    const { container } = render(<Kbd>Esc</Kbd>)
    expect(classes(container.querySelector('kbd'))).toContain('bg-(--bg-key)')
  })

  it('sits on the card fill on a washed strip, with no second fill to fight it (cn does not merge)', () => {
    const { container } = render(<Kbd tone="card">Esc</Kbd>)
    const cls = classes(container.querySelector('kbd'))
    expect(cls).toContain('bg-(--bg-card)')
    expect(cls).not.toContain('bg-(--bg-key)')
  })

  it('leaves fill and ink out of the shared shape, so a caller that tones it gets one of each', () => {
    expect(KBD_CLASS).not.toMatch(/(?:^|\s)(?:bg|text)-\(--(?:bg|color)/)
  })
})
