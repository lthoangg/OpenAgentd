import { afterEach, describe, expect, it } from 'bun:test'
import { cleanup, render, screen } from '@testing-library/react'

import { MiddleCut } from '@/components/ui/text/middle-cut'

afterEach(cleanup)

const parts = (text: string) => {
  const { container } = render(<MiddleCut text={text} />)
  return Array.from(container.querySelectorAll('[data-middle-cut] > :not(.sr-only)')) as HTMLElement[]
}

describe('MiddleCut', () => {
  it('keeps the end of a long name and lets only its start shorten', () => {
    const [start, end] = parts('InvoiceLineItemTableRowWithDiscounts12.tsx')
    expect(end.textContent).toBe('counts12.tsx')
    expect(end.className).toContain('shrink-0')
    expect(start.className).toContain('truncate')
    expect(start.textContent! + end.textContent!).toBe('InvoiceLineItemTableRowWithDiscounts12.tsx')
  })

  it('is read as one name, not as its parts', () => {
    render(<button type="button"><MiddleCut text="web/src/components/WorkspacePanel/ChangedFileLine.tsx" /></button>)
    expect(screen.getByRole('button', { name: 'web/src/components/WorkspacePanel/ChangedFileLine.tsx' })).toBeTruthy()
  })

  it('leaves a short name in one piece', () => {
    expect(parts('main.rs').map((part) => part.textContent)).toEqual(['main.rs'])
  })

  it('gives up the folders of a path or a branch before its last name', () => {
    const [folders, start, end] = parts('web/src/components/WorkspacePanel/ChangedFileLine.tsx')
    expect([folders, start, end].map((part) => part.textContent)).toEqual(['web/src/components/WorkspacePanel', '/Changed', 'FileLine.tsx'])
    expect(folders.className).toContain('shrink-99999')
    expect(end.className).toContain('shrink-0')
    expect(parts('openagentd/rework-sidebar').map((part) => part.textContent)).toEqual(['openagentd', '/rework-sidebar'])
  })

  it('never splits a character in two', () => {
    expect(parts(`${'a'.repeat(20)}😀bcdefghijkl`).map((part) => part.textContent)).toEqual(['a'.repeat(20), '😀bcdefghijkl'])
  })
})
