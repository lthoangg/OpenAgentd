import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render } from '@testing-library/react'

import { MiddleCut } from '@/components/ui/text/middle-cut'

afterEach(cleanup)

const parts = (text: string) => {
  const { container } = render(<MiddleCut text={text} />)
  return Array.from(container.querySelector('[data-middle-cut]')!.children) as HTMLElement[]
}

describe('MiddleCut', () => {
  it('keeps the end of a long name and lets only its start shorten', () => {
    const [start, end] = parts('InvoiceLineItemTableRowWithDiscounts12.tsx')
    expect(end.textContent).toBe('counts12.tsx')
    expect(end.className).toContain('shrink-0')
    expect(start.className).toContain('truncate')
    expect(start.textContent! + end.textContent!).toBe('InvoiceLineItemTableRowWithDiscounts12.tsx')
  })

  it('leaves a short name in one piece', () => {
    expect(parts('main.rs').map((part) => part.textContent)).toEqual(['main.rs'])
  })

  it('never splits a character in two', () => {
    expect(parts(`${'a'.repeat(20)}😀bcdefghijkl`).map((part) => part.textContent)).toEqual(['a'.repeat(20), '😀bcdefghijkl'])
  })
})
